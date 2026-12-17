using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

namespace Launchpad.Api.Tests;

public class VoiceVentTests : IDisposable
{
    private readonly ApiFactory _api = new();

    public void Dispose() => _api.Dispose();

    // ---------- Helpers ----------

    static readonly byte[] WebM = [0x1A, 0x45, 0xDF, 0xA3];
    static readonly byte[] Mp4 = [0, 0, 0, 0x18, (byte)'f', (byte)'t', (byte)'y', (byte)'p', (byte)'M', (byte)'4', (byte)'A', (byte)' '];
    static readonly byte[] Ogg = "OggS"u8.ToArray();

    static string NewKey() => Convert.ToBase64String(RandomNumberGenerator.GetBytes(32)).TrimEnd('=').Replace('+', '-').Replace('/', '_');

    HttpClient Browser(string? key = null, string network = "10.0.0.1")
    {
        var client = _api.CreateClient();
        client.DefaultRequestHeaders.Add("X-Vent-Key", key ?? NewKey());
        client.DefaultRequestHeaders.Add("X-Forwarded-For", network);
        return client;
    }

    static ByteArrayContent Audio(byte[]? start = null, int size = 2000, string claimed = "audio/webm")
    {
        var bytes = new byte[size];
        RandomNumberGenerator.Fill(bytes);
        (start ?? WebM).CopyTo(bytes, 0);
        var content = new ByteArrayContent(bytes);
        content.Headers.ContentType = new MediaTypeHeaderValue(claimed);
        return content;
    }

    static async Task<string> Scream(HttpClient browser, int seconds = 20, string voice = "robot")
    {
        var response = await browser.PostAsync($"/api/vent/clips?seconds={seconds}&voice={voice}", Audio());
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString()!;
    }

    static async Task<string> Reply(HttpClient browser, string clipId, int seconds = 10)
    {
        var response = await browser.PostAsync($"/api/vent/clips/{clipId}/replies?seconds={seconds}&voice=deep", Audio(Ogg, 1500));
        response.EnsureSuccessStatusCode();
        return (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString()!;
    }

    static async Task<JsonElement[]> Orbit(HttpClient browser) =>
        (await browser.GetFromJsonAsync<JsonElement[]>("/api/vent/orbit"))!;

    static async Task<JsonElement[]> Mine(HttpClient browser) =>
        (await browser.GetFromJsonAsync<JsonElement[]>("/api/vent/mine"))!;

    static Task<HttpResponseMessage> Report(HttpClient browser, string type, string id, string reason = "threat-or-hate") =>
        browser.PostAsJsonAsync("/api/vent/reports", new { targetType = type, targetId = id, reason });

    // ---------- The browser key ----------

    [Theory]
    [InlineData(null)]
    [InlineData("")]
    [InlineData("short")]
    [InlineData("has spaces and is long enough to pass the length check!!")]
    [InlineData("<script>alert(1)</script>aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa")]
    public async Task Every_endpoint_needs_a_valid_browser_key(string? key)
    {
        var client = _api.CreateClient();
        if (key is not null) client.DefaultRequestHeaders.TryAddWithoutValidation("X-Vent-Key", key);

        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/api/vent/orbit")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.GetAsync("/api/vent/mine")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await client.PostAsync("/api/vent/clips?seconds=5&voice=own", Audio())).StatusCode);
    }

    // ---------- Screaming ----------

    [Fact]
    public async Task A_scream_shows_in_my_orbs_and_in_other_peoples_orbit_but_not_mine()
    {
        var me = Browser();
        var stranger = Browser(network: "10.0.0.2");

        var id = await Scream(me, seconds: 41, voice: "deep");

        var mine = await Mine(me);
        Assert.Single(mine);
        Assert.Equal(id, mine[0].GetProperty("id").GetString());
        Assert.Equal(41, mine[0].GetProperty("seconds").GetInt32());
        Assert.Empty(await Orbit(me));
        Assert.Equal(id, Assert.Single(await Orbit(stranger)).GetProperty("id").GetString());
        Assert.Empty(await Mine(stranger));
    }

    [Fact]
    public async Task Clip_ids_are_random_and_unguessable()
    {
        var me = Browser();
        var ids = new[] { await Scream(me), await Scream(me), await Scream(me) };

        Assert.All(ids, id => Assert.Matches("^[A-Za-z0-9_-]{22}$", id));
        Assert.Equal(3, ids.Distinct().Count());
    }

    [Theory]
    [InlineData(0, "own")]
    [InlineData(61, "own")]
    [InlineData(-5, "own")]
    [InlineData(20, "whisper")]
    [InlineData(20, "")]
    public async Task Length_and_voice_are_checked(int seconds, string voice)
    {
        var response = await Browser().PostAsync($"/api/vent/clips?seconds={seconds}&voice={voice}", Audio());

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Files_that_are_not_audio_are_refused_whatever_they_claim_to_be()
    {
        var me = Browser();
        var page = new ByteArrayContent(Encoding.UTF8.GetBytes("<html><script>alert(document.cookie)</script></html>" + new string(' ', 500)));
        page.Headers.ContentType = new MediaTypeHeaderValue("audio/webm");
        var exe = Audio([(byte)'M', (byte)'Z'], claimed: "audio/mp4");

        Assert.Equal(HttpStatusCode.BadRequest, (await me.PostAsync("/api/vent/clips?seconds=5&voice=own", page)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await me.PostAsync("/api/vent/clips?seconds=5&voice=own", exe)).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await me.PostAsync("/api/vent/clips?seconds=5&voice=own", Audio(size: 100))).StatusCode);
        Assert.Empty(await Mine(me));
    }

    [Theory]
    [InlineData("webm", "audio/webm")]
    [InlineData("mp4", "audio/mp4")]
    [InlineData("ogg", "audio/ogg")]
    public async Task Audio_is_served_with_the_type_its_bytes_show_not_the_type_claimed(string format, string expected)
    {
        var start = format switch { "webm" => WebM, "mp4" => Mp4, _ => Ogg };
        var me = Browser();
        var response = await me.PostAsync("/api/vent/clips?seconds=5&voice=own", Audio(start, claimed: "text/html"));
        response.EnsureSuccessStatusCode();
        var id = (await response.Content.ReadFromJsonAsync<JsonElement>()).GetProperty("id").GetString();

        var audio = await Browser(network: "10.0.0.9").GetAsync($"/api/vent/clips/{id}/audio");

        Assert.Equal(HttpStatusCode.OK, audio.StatusCode);
        Assert.Equal(expected, audio.Content.Headers.ContentType!.MediaType);
        Assert.Equal("nosniff", audio.Headers.GetValues("X-Content-Type-Options").Single());
        Assert.Contains("sandbox", audio.Headers.GetValues("Content-Security-Policy").Single());
        Assert.Equal("same-origin", audio.Headers.GetValues("Cross-Origin-Resource-Policy").Single());
        Assert.Contains("private", audio.Headers.CacheControl!.ToString());
    }

    [Fact]
    public async Task Recordings_over_the_size_limit_are_refused()
    {
        var response = await Browser().PostAsync("/api/vent/clips?seconds=60&voice=own", Audio(size: VoiceVent.MaxClipBytes + 1));

        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, response.StatusCode);
    }

    [Fact]
    public async Task One_browser_can_only_scream_so_much_in_a_day()
    {
        _api.Settings["VoiceVent:ClipsPerDay"] = "2";
        var me = Browser();
        await Scream(me);
        await Scream(me);

        var third = await me.PostAsync("/api/vent/clips?seconds=5&voice=own", Audio());

        Assert.Equal(HttpStatusCode.BadRequest, third.StatusCode);
        _api.Clock.Now += TimeSpan.FromHours(25);
        await Scream(me); // a new day
    }

    [Fact]
    public async Task New_keys_from_the_same_network_still_hit_the_network_limit()
    {
        _api.Settings["VoiceVent:ClipsPerDayPerNetwork"] = "3";
        for (var i = 0; i < 3; i++) await Scream(Browser(network: "10.1.1.1"));

        var response = await Browser(network: "10.1.1.1").PostAsync("/api/vent/clips?seconds=5&voice=own", Audio());

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        await Scream(Browser(network: "10.1.1.2")); // other networks are fine
    }

    [Fact]
    public async Task Uploads_are_rate_limited_per_minute()
    {
        _api.Settings["RateLimits:UploadsPerMinute"] = "2";
        var me = Browser();
        await Scream(me);
        await Scream(me);

        var response = await me.PostAsync("/api/vent/clips?seconds=5&voice=own", Audio());

        Assert.Equal(HttpStatusCode.TooManyRequests, response.StatusCode);
        Assert.Equal("60", response.Headers.GetValues("Retry-After").Single());
    }

    // ---------- Ownership ----------

    [Fact]
    public async Task Only_the_owner_can_delete_a_scream()
    {
        var me = Browser();
        var stranger = Browser(network: "10.0.0.2");
        var id = await Scream(me);

        Assert.Equal(HttpStatusCode.NotFound, (await stranger.DeleteAsync($"/api/vent/clips/{id}")).StatusCode);
        Assert.Single(await Mine(me));

        Assert.Equal(HttpStatusCode.NoContent, (await me.DeleteAsync($"/api/vent/clips/{id}")).StatusCode);
        Assert.Empty(await Mine(me));
        Assert.Equal(HttpStatusCode.NotFound, (await stranger.GetAsync($"/api/vent/clips/{id}/audio")).StatusCode);
    }

    [Fact]
    public async Task Unknown_or_malformed_ids_give_not_found()
    {
        var me = Browser();

        Assert.Equal(HttpStatusCode.NotFound, (await me.GetAsync("/api/vent/clips/AAAAAAAAAAAAAAAAAAAAAA/audio")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await me.GetAsync("/api/vent/clips/1' OR '1'='1/audio")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await me.GetAsync("/api/vent/replies/..%2F..%2Fetc/audio")).StatusCode);
    }

    // ---------- Reactions ----------

    [Fact]
    public async Task Reactions_are_one_per_browser_and_can_change()
    {
        var owner = Browser();
        var listener = Browser(network: "10.0.0.2");
        var id = await Scream(owner);

        var hug = await (await listener.PutAsJsonAsync($"/api/vent/clips/{id}/reaction", new { kind = "hug" })).Content.ReadFromJsonAsync<JsonElement>();
        await listener.PutAsJsonAsync($"/api/vent/clips/{id}/reaction", new { kind = "hug" });
        var same = await (await listener.PutAsJsonAsync($"/api/vent/clips/{id}/reaction", new { kind = "same" })).Content.ReadFromJsonAsync<JsonElement>();
        var none = await (await listener.PutAsJsonAsync($"/api/vent/clips/{id}/reaction", new { kind = (string?)null })).Content.ReadFromJsonAsync<JsonElement>();

        Assert.Equal(1, hug.GetProperty("hugs").GetInt32());
        Assert.Equal(0, same.GetProperty("hugs").GetInt32());
        Assert.Equal(1, same.GetProperty("sames").GetInt32());
        Assert.Equal(0, none.GetProperty("sames").GetInt32());
    }

    [Fact]
    public async Task You_cannot_react_to_your_own_scream_or_with_made_up_reactions()
    {
        var owner = Browser();
        var id = await Scream(owner);

        Assert.Equal(HttpStatusCode.BadRequest, (await owner.PutAsJsonAsync($"/api/vent/clips/{id}/reaction", new { kind = "hug" })).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Browser().PutAsJsonAsync($"/api/vent/clips/{id}/reaction", new { kind = "love" })).StatusCode);
    }

    // ---------- Replies ----------

    [Fact]
    public async Task Only_the_screamer_and_the_replier_can_hear_a_reply()
    {
        var owner = Browser();
        var replier = Browser(network: "10.0.0.2");
        var someoneElse = Browser(network: "10.0.0.3");
        var clip = await Scream(owner);

        var reply = await Reply(replier, clip);

        var replies = (await Mine(owner))[0].GetProperty("replies");
        Assert.Equal(reply, replies[0].GetProperty("id").GetString());
        Assert.Equal(HttpStatusCode.OK, (await owner.GetAsync($"/api/vent/replies/{reply}/audio")).StatusCode);
        Assert.Equal(HttpStatusCode.OK, (await replier.GetAsync($"/api/vent/replies/{reply}/audio")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await someoneElse.GetAsync($"/api/vent/replies/{reply}/audio")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await _api.CreateClient().GetAsync($"/api/vent/replies/{reply}/audio")).StatusCode);
    }

    [Fact]
    public async Task Replies_are_checked_like_screams()
    {
        var owner = Browser();
        var replier = Browser(network: "10.0.0.2");
        var clip = await Scream(owner);

        Assert.Equal(HttpStatusCode.BadRequest, (await owner.PostAsync($"/api/vent/clips/{clip}/replies?seconds=5&voice=own", Audio())).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await replier.PostAsync($"/api/vent/clips/{clip}/replies?seconds=31&voice=own", Audio())).StatusCode);
        Assert.Equal(HttpStatusCode.RequestEntityTooLarge, (await replier.PostAsync($"/api/vent/clips/{clip}/replies?seconds=30&voice=own", Audio(size: VoiceVent.MaxReplyBytes + 1))).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await replier.PostAsync($"/api/vent/clips/{clip}/replies?seconds=5&voice=own", Audio([0x00, 0x01]))).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await replier.PostAsync("/api/vent/clips/AAAAAAAAAAAAAAAAAAAAAA/replies?seconds=5&voice=own", Audio())).StatusCode);
    }

    [Fact]
    public async Task One_person_can_only_reply_a_few_times_to_the_same_scream()
    {
        var clip = await Scream(Browser());
        var replier = Browser(network: "10.0.0.2");
        for (var i = 0; i < 3; i++) await Reply(replier, clip);

        var fourth = await replier.PostAsync($"/api/vent/clips/{clip}/replies?seconds=5&voice=own", Audio());

        Assert.Equal(HttpStatusCode.BadRequest, fourth.StatusCode);
    }

    // ---------- Reports ----------

    [Fact]
    public async Task Three_reports_from_different_networks_hide_a_scream()
    {
        var owner = Browser();
        var clip = await Scream(owner);

        for (var i = 1; i <= 2; i++)
            Assert.Equal(HttpStatusCode.NoContent, (await Report(Browser(network: $"10.2.0.{i}"), "clip", clip)).StatusCode);
        Assert.Single(await Orbit(Browser(network: "10.9.9.9")));

        await Report(Browser(network: "10.2.0.3"), "clip", clip);

        var listener = Browser(network: "10.9.9.9");
        Assert.Empty(await Orbit(listener));
        Assert.Equal(HttpStatusCode.NotFound, (await listener.GetAsync($"/api/vent/clips/{clip}/audio")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await listener.PostAsync($"/api/vent/clips/{clip}/replies?seconds=5&voice=own", Audio())).StatusCode);
        // The owner can still see and hear it, marked hidden.
        Assert.True((await Mine(owner))[0].GetProperty("hidden").GetBoolean());
        Assert.Equal(HttpStatusCode.OK, (await owner.GetAsync($"/api/vent/clips/{clip}/audio")).StatusCode);
    }

    [Fact]
    public async Task Many_keys_on_one_network_cannot_hide_a_scream()
    {
        var clip = await Scream(Browser());

        for (var i = 0; i < 6; i++) await Report(Browser(network: "10.3.3.3"), "clip", clip);

        Assert.Single(await Orbit(Browser(network: "10.9.9.9")));
    }

    [Fact]
    public async Task A_reported_scream_leaves_the_reporters_orbit_straight_away()
    {
        var clip = await Scream(Browser());
        var reporter = Browser(network: "10.4.4.4");
        Assert.Single(await Orbit(reporter));

        await Report(reporter, "clip", clip);

        Assert.Empty(await Orbit(reporter));
    }

    [Fact]
    public async Task You_can_only_report_what_you_could_hear()
    {
        var owner = Browser();
        var replier = Browser(network: "10.0.0.2");
        var clip = await Scream(owner);
        var reply = await Reply(replier, clip);

        Assert.Equal(HttpStatusCode.NotFound, (await Report(owner, "clip", clip)).StatusCode);          // your own
        Assert.Equal(HttpStatusCode.NotFound, (await Report(Browser(), "reply", reply)).StatusCode);   // not your scream
        Assert.Equal(HttpStatusCode.NoContent, (await Report(owner, "reply", reply)).StatusCode);      // a reply to you
        Assert.Equal(HttpStatusCode.BadRequest, (await Report(Browser(), "clip", clip, "boring")).StatusCode);
        Assert.Equal(HttpStatusCode.BadRequest, (await Report(Browser(), "user", clip)).StatusCode);
    }

    [Fact]
    public async Task Hidden_replies_disappear_from_the_screamers_list()
    {
        var owner = Browser();
        var clip = await Scream(owner);
        var reply = await Reply(Browser(network: "10.0.0.2"), clip);

        // Only the screamer can report a reply, so in practice it takes the screamer plus others;
        // here three reports are written straight to the database from different networks.
        using (var scope = _api.Services.CreateScope())
        {
            var db = scope.ServiceProvider.GetRequiredService<LaunchpadDb>();
            for (var i = 0; i < 2; i++)
                db.VentReports.Add(new VentReport { TargetType = "reply", TargetId = reply, ReporterHash = $"r{i}", IpHash = $"n{i}", Reason = "spam", CreatedAt = DateTime.UtcNow });
            await db.SaveChangesAsync();
        }
        await Report(owner, "reply", reply);

        Assert.Equal(0, (await Mine(owner))[0].GetProperty("replies").GetArrayLength());
        Assert.Equal(HttpStatusCode.NotFound, (await owner.GetAsync($"/api/vent/replies/{reply}/audio")).StatusCode);
    }

    // ---------- 24 hours ----------

    [Fact]
    public async Task After_24_hours_everything_is_gone()
    {
        var owner = Browser();
        var listener = Browser(network: "10.0.0.2");
        var clip = await Scream(owner);
        var reply = await Reply(listener, clip);
        await listener.PutAsJsonAsync($"/api/vent/clips/{clip}/reaction", new { kind = "hug" });

        _api.Clock.Now += TimeSpan.FromHours(24) + TimeSpan.FromMinutes(1);

        Assert.Empty(await Mine(owner));
        Assert.Empty(await Orbit(listener));
        Assert.Equal(HttpStatusCode.NotFound, (await listener.GetAsync($"/api/vent/clips/{clip}/audio")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await owner.GetAsync($"/api/vent/replies/{reply}/audio")).StatusCode);

        await _api.Services.GetRequiredService<VentCleanup>().RunOnceAsync();

        using var scope = _api.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<LaunchpadDb>();
        Assert.Equal(0, await db.VentClips.CountAsync());
        Assert.Equal(0, await db.VentClipAudio.CountAsync());
        Assert.Equal(0, await db.VentReplies.CountAsync());
        Assert.Equal(0, await db.VentReplyAudio.CountAsync());
        Assert.Equal(0, await db.VentReactions.CountAsync());
    }

    [Fact]
    public async Task The_database_never_stores_the_key_or_the_ip_address()
    {
        var key = NewKey();
        await Scream(Browser(key, network: "203.0.113.77"));

        using var scope = _api.Services.CreateScope();
        var clip = await scope.ServiceProvider.GetRequiredService<LaunchpadDb>().VentClips.SingleAsync();
        Assert.DoesNotContain(key, clip.OwnerHash);
        Assert.Equal(64, clip.OwnerHash.Length);
        Assert.DoesNotContain("203.0.113.77", clip.IpHash);
    }
}
