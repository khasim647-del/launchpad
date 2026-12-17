using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.EntityFrameworkCore;

namespace Launchpad.Api;

// Voice Vent: anonymous voice clips that fade after 24 hours.
//
// Nobody signs in. Each browser makes a random key once and sends it in the X-Vent-Key header.
// The server only ever stores the key's SHA-256, so it can tell "your" clips apart without
// knowing who anyone is. Requiring that header also stops other websites from posting on a
// visitor's behalf, because a custom header needs a CORS preflight that only our site passes.
//
// Voices are disguised in the browser before upload, so the real voice never reaches us.
public static partial class VoiceVent
{
    public const string KeyHeader = "X-Vent-Key";
    public static readonly TimeSpan Lifetime = TimeSpan.FromHours(24);

    public const int MaxClipSeconds = 60;
    public const int MaxReplySeconds = 30;
    public const int MaxClipBytes = 1_200_000;  // 60 s of compressed audio, with room to spare
    public const int MaxReplyBytes = 700_000;
    const int MinAudioBytes = 256;

    public static readonly string[] Voices = ["own", "deep", "robot", "squeaky"];
    public static readonly string[] ReactionKinds = ["hug", "same", "strong"];
    public static readonly string[] ReportReasons = ["real-person", "threat-or-hate", "sexual", "child", "spam"];

    public const int HideAfterReports = 3; // reports from 3 different networks hide a clip or reply

    [GeneratedRegex("^[A-Za-z0-9_-]{32,64}$")]
    private static partial Regex KeyPattern();

    [GeneratedRegex("^[A-Za-z0-9_-]{22}$")]
    private static partial Regex IdPattern();

    public static void MapVoiceVent(this WebApplication app)
    {
        var vent = app.MapGroup("/api/vent");
        var limits = app.Services.GetRequiredService<VentLimits>();
        var ipHasher = app.Services.GetRequiredService<IpHasher>();

        // ---------- Recording a clip ----------

        vent.MapPost("/clips", async (HttpContext http, int? seconds, string? voice, LaunchpadDb db, TimeProvider clock) =>
        {
            if (Owner(http) is not { } owner) return BadKey();
            if (seconds is not (>= 1 and <= MaxClipSeconds)) return Results.BadRequest($"A scream is 1–{MaxClipSeconds} seconds.");
            if (!Voices.Contains(voice)) return Results.BadRequest("Unknown voice.");

            var now = clock.GetUtcNow().UtcDateTime;
            var ip = ipHasher.Hash(http);
            var dayAgo = now.AddDays(-1);
            if (await db.VentClips.CountAsync(c => c.OwnerHash == owner && c.CreatedAt > dayAgo) >= limits.ClipsPerDay
                || await db.VentClips.CountAsync(c => c.IpHash == ip && c.CreatedAt > dayAgo) >= limits.ClipsPerDayPerNetwork)
                return Results.BadRequest("That's a lot of screaming for one day. Try again tomorrow.");
            if (await db.VentClips.CountAsync(c => c.ExpiresAt > now) >= limits.MaxActiveClips)
                return Results.Problem("The void is full right now. Please try again later.", statusCode: 503);

            var (audio, type, error) = await ReadAudio(http.Request, MaxClipBytes);
            if (error is not null) return error;

            var clip = new VentClip
            {
                Id = NewId(), OwnerHash = owner, IpHash = ip, Seconds = seconds.Value, Voice = voice!,
                ContentType = type!, CreatedAt = now, ExpiresAt = now + Lifetime,
            };
            db.VentClips.Add(clip);
            db.VentClipAudio.Add(new VentClipAudio { ClipId = clip.Id, Bytes = audio! });
            await db.SaveChangesAsync();
            return Results.Ok(new { clip.Id, clip.ExpiresAt });
        }).RequireRateLimiting(RateLimits.Upload);

        // ---------- Voices in orbit (other people's clips, picked at random) ----------

        vent.MapGet("/orbit", async (HttpContext http, LaunchpadDb db, TimeProvider clock) =>
        {
            if (Owner(http) is not { } owner) return BadKey();
            var now = clock.GetUtcNow().UtcDateTime;

            var reported = db.VentReports.Where(r => r.ReporterHash == owner && r.TargetType == "clip").Select(r => r.TargetId);
            var clips = await db.VentClips.AsNoTracking()
                .Where(c => !c.Hidden && c.ExpiresAt > now && c.OwnerHash != owner && !reported.Contains(c.Id))
                .OrderBy(c => EF.Functions.Random())
                .Take(10)
                .Select(c => new { c.Id, c.Seconds, c.Voice, c.CreatedAt, c.ExpiresAt, c.Hugs, c.Sames, c.Strongs })
                .ToListAsync();

            var ids = clips.Select(c => c.Id).ToList();
            var mine = await db.VentReactions.AsNoTracking()
                .Where(r => r.OwnerHash == owner && ids.Contains(r.ClipId))
                .ToDictionaryAsync(r => r.ClipId, r => r.Kind);

            return Results.Ok(clips.Select(c => new
            {
                c.Id, c.Seconds, c.Voice, c.CreatedAt, c.ExpiresAt, c.Hugs, c.Sames, c.Strongs,
                MyReaction = mine.GetValueOrDefault(c.Id),
            }));
        }).RequireRateLimiting(RateLimits.Read);

        // Anyone with a key may listen to a clip that is still in orbit; its owner always may.
        vent.MapGet("/clips/{id}/audio", async (HttpContext http, string id, LaunchpadDb db, TimeProvider clock) =>
        {
            if (Owner(http) is not { } owner) return BadKey();
            if (!IdPattern().IsMatch(id)) return Results.NotFound();
            var now = clock.GetUtcNow().UtcDateTime;

            var clip = await db.VentClips.AsNoTracking()
                .Where(c => c.Id == id && c.ExpiresAt > now && (!c.Hidden || c.OwnerHash == owner))
                .Select(c => new { c.ContentType })
                .SingleOrDefaultAsync();
            if (clip is null) return Results.NotFound();

            var audio = await db.VentClipAudio.AsNoTracking().Where(a => a.ClipId == id).Select(a => a.Bytes).SingleAsync();
            return AudioResult(http, audio, clip.ContentType);
        }).RequireRateLimiting(RateLimits.Read);

        // ---------- My clips ----------

        vent.MapGet("/mine", async (HttpContext http, LaunchpadDb db, TimeProvider clock) =>
        {
            if (Owner(http) is not { } owner) return BadKey();
            var now = clock.GetUtcNow().UtcDateTime;

            var clips = await db.VentClips.AsNoTracking()
                .Where(c => c.OwnerHash == owner && c.ExpiresAt > now)
                .OrderByDescending(c => c.CreatedAt)
                .Select(c => new
                {
                    c.Id, c.Seconds, c.Voice, c.CreatedAt, c.ExpiresAt, c.Hidden, c.Hugs, c.Sames, c.Strongs,
                    Replies = db.VentReplies
                        .Where(r => r.ClipId == c.Id && !r.Hidden)
                        .OrderByDescending(r => r.CreatedAt)
                        .Select(r => new { r.Id, r.Seconds, r.Voice, r.CreatedAt })
                        .ToList(),
                })
                .ToListAsync();
            return Results.Ok(clips);
        }).RequireRateLimiting(RateLimits.Read);

        vent.MapDelete("/clips/{id}", async (HttpContext http, string id, LaunchpadDb db) =>
        {
            if (Owner(http) is not { } owner) return BadKey();
            // Only the owner can delete; anyone else gets the same answer as for a clip that doesn't exist.
            var deleted = await db.VentClips.Where(c => c.Id == id && c.OwnerHash == owner).ExecuteDeleteAsync();
            if (deleted == 0) return Results.NotFound();
            await db.VentReports.Where(r => r.TargetType == "clip" && r.TargetId == id).ExecuteDeleteAsync();
            return Results.NoContent();
        }).RequireRateLimiting(RateLimits.Action);

        // ---------- Reacting ----------

        vent.MapPut("/clips/{id}/reaction", async (HttpContext http, string id, ReactionRequest request, LaunchpadDb db, TimeProvider clock) =>
        {
            if (Owner(http) is not { } owner) return BadKey();
            var kind = request.Kind;
            if (kind is not null && !ReactionKinds.Contains(kind)) return Results.BadRequest("Unknown reaction.");
            var now = clock.GetUtcNow().UtcDateTime;

            var clip = await db.VentClips.SingleOrDefaultAsync(c => c.Id == id && !c.Hidden && c.ExpiresAt > now);
            if (clip is null) return Results.NotFound();
            if (clip.OwnerHash == owner) return Results.BadRequest("You can't react to your own scream.");

            var existing = await db.VentReactions.SingleOrDefaultAsync(r => r.ClipId == id && r.OwnerHash == owner);
            if (existing is not null) Count(clip, existing.Kind, -1);
            if (kind is not null) Count(clip, kind, +1);

            if (existing is null && kind is not null)
                db.VentReactions.Add(new VentReaction { ClipId = id, OwnerHash = owner, Kind = kind });
            else if (existing is not null && kind is null)
                db.VentReactions.Remove(existing);
            else if (existing is not null)
                existing.Kind = kind!;
            await db.SaveChangesAsync();
            return Results.Ok(new { clip.Hugs, clip.Sames, clip.Strongs, MyReaction = kind });
        }).RequireRateLimiting(RateLimits.Action);

        // ---------- Replying ----------

        vent.MapPost("/clips/{id}/replies", async (HttpContext http, string id, int? seconds, string? voice, LaunchpadDb db, TimeProvider clock) =>
        {
            if (Owner(http) is not { } owner) return BadKey();
            if (seconds is not (>= 1 and <= MaxReplySeconds)) return Results.BadRequest($"A reply is 1–{MaxReplySeconds} seconds.");
            if (!Voices.Contains(voice)) return Results.BadRequest("Unknown voice.");
            var now = clock.GetUtcNow().UtcDateTime;

            var clip = await db.VentClips.SingleOrDefaultAsync(c => c.Id == id && !c.Hidden && c.ExpiresAt > now);
            if (clip is null) return Results.NotFound();
            if (clip.OwnerHash == owner) return Results.BadRequest("You can't reply to your own scream.");

            var ip = ipHasher.Hash(http);
            var dayAgo = now.AddDays(-1);
            if (await db.VentReplies.CountAsync(r => r.ClipId == id && r.AuthorHash == owner) >= limits.RepliesPerClipPerPerson
                || clip.ReplyCount >= limits.RepliesPerClip)
                return Results.BadRequest("This scream has enough replies.");
            if (await db.VentReplies.CountAsync(r => r.AuthorHash == owner && r.CreatedAt > dayAgo) >= limits.RepliesPerDay
                || await db.VentReplies.CountAsync(r => r.IpHash == ip && r.CreatedAt > dayAgo) >= limits.RepliesPerDayPerNetwork)
                return Results.BadRequest("You've sent a lot of replies today. Try again tomorrow.");

            var (audio, type, error) = await ReadAudio(http.Request, MaxReplyBytes);
            if (error is not null) return error;

            var reply = new VentReply
            {
                Id = NewId(), ClipId = id, AuthorHash = owner, IpHash = ip, Seconds = seconds.Value, Voice = voice!,
                ContentType = type!, CreatedAt = now,
            };
            db.VentReplies.Add(reply);
            db.VentReplyAudio.Add(new VentReplyAudio { ReplyId = reply.Id, Bytes = audio! });
            clip.ReplyCount++;
            await db.SaveChangesAsync();
            return Results.Ok(new { reply.Id });
        }).RequireRateLimiting(RateLimits.Upload);

        // Only the person who screamed, or the one who replied, can hear a reply.
        vent.MapGet("/replies/{id}/audio", async (HttpContext http, string id, LaunchpadDb db, TimeProvider clock) =>
        {
            if (Owner(http) is not { } owner) return BadKey();
            if (!IdPattern().IsMatch(id)) return Results.NotFound();
            var now = clock.GetUtcNow().UtcDateTime;

            var reply = await db.VentReplies.AsNoTracking()
                .Where(r => r.Id == id)
                .Join(db.VentClips, r => r.ClipId, c => c.Id, (r, c) => new { r, c })
                .Where(x => x.c.ExpiresAt > now
                    && ((x.c.OwnerHash == owner && !x.r.Hidden) || x.r.AuthorHash == owner))
                .Select(x => new { x.r.ContentType })
                .SingleOrDefaultAsync();
            if (reply is null) return Results.NotFound();

            var audio = await db.VentReplyAudio.AsNoTracking().Where(a => a.ReplyId == id).Select(a => a.Bytes).SingleAsync();
            return AudioResult(http, audio, reply.ContentType);
        }).RequireRateLimiting(RateLimits.Read);

        // ---------- Reporting ----------

        vent.MapPost("/reports", async (HttpContext http, ReportRequest request, LaunchpadDb db, TimeProvider clock) =>
        {
            if (Owner(http) is not { } owner) return BadKey();
            if (request.TargetType is not ("clip" or "reply") || request.TargetId is null || !IdPattern().IsMatch(request.TargetId))
                return Results.BadRequest("Unknown item.");
            if (!ReportReasons.Contains(request.Reason)) return Results.BadRequest("Pick a reason.");
            var now = clock.GetUtcNow().UtcDateTime;
            var ip = ipHasher.Hash(http);
            var id = request.TargetId;

            // You can report what you were able to hear: a clip in orbit, or a reply to your own clip.
            bool canSee = request.TargetType == "clip"
                ? await db.VentClips.AnyAsync(c => c.Id == id && c.ExpiresAt > now && c.OwnerHash != owner)
                : await db.VentReplies.Where(r => r.Id == id)
                    .Join(db.VentClips, r => r.ClipId, c => c.Id, (r, c) => c)
                    .AnyAsync(c => c.OwnerHash == owner && c.ExpiresAt > now);
            if (!canSee) return Results.NotFound();

            if (await db.VentReports.AnyAsync(r => r.TargetType == request.TargetType && r.TargetId == id && r.ReporterHash == owner))
                return Results.NoContent(); // already reported: nothing more to do
            if (await db.VentReports.CountAsync(r => r.IpHash == ip && r.CreatedAt > now.AddDays(-1)) >= limits.ReportsPerDayPerNetwork)
                return Results.BadRequest("You've reported a lot today. Thank you; we'll look at those first.");

            db.VentReports.Add(new VentReport
            {
                TargetType = request.TargetType, TargetId = id, ReporterHash = owner, IpHash = ip, Reason = request.Reason!, CreatedAt = now,
            });
            await db.SaveChangesAsync();

            // Count different networks, not different keys: one person can make many keys but has few networks.
            var networks = await db.VentReports.Where(r => r.TargetType == request.TargetType && r.TargetId == id)
                .Select(r => r.IpHash).Distinct().CountAsync();
            if (networks >= HideAfterReports)
            {
                if (request.TargetType == "clip")
                    await db.VentClips.Where(c => c.Id == id).ExecuteUpdateAsync(s => s.SetProperty(c => c.Hidden, true));
                else
                    await db.VentReplies.Where(r => r.Id == id).ExecuteUpdateAsync(s => s.SetProperty(r => r.Hidden, true));
            }
            return Results.NoContent();
        }).RequireRateLimiting(RateLimits.Action);
    }

    // ---------- Helpers ----------

    static string? Owner(HttpContext http)
    {
        var key = http.Request.Headers[KeyHeader].ToString();
        return KeyPattern().IsMatch(key) ? Convert.ToHexString(SHA256.HashData(Encoding.ASCII.GetBytes(key))) : null;
    }

    static IResult BadKey() => Results.BadRequest("Missing or invalid browser key.");

    static string NewId() => Convert.ToBase64String(RandomNumberGenerator.GetBytes(16))
        .TrimEnd('=').Replace('+', '-').Replace('/', '_');

    static void Count(VentClip clip, string kind, int delta)
    {
        switch (kind)
        {
            case "hug": clip.Hugs = Math.Max(0, clip.Hugs + delta); break;
            case "same": clip.Sames = Math.Max(0, clip.Sames + delta); break;
            case "strong": clip.Strongs = Math.Max(0, clip.Strongs + delta); break;
        }
    }

    static IResult AudioResult(HttpContext http, byte[] audio, string contentType)
    {
        // The browser may keep it a while, but only for this visitor, and never shared caches.
        http.Response.Headers.CacheControl = "private, max-age=3600";
        return Results.File(audio, contentType);
    }

    // Reads the request body, refusing anything too big, and works out the real audio type from
    // the file's first bytes. Whatever Content-Type the browser claims is ignored.
    static async Task<(byte[]? Audio, string? Type, IResult? Error)> ReadAudio(HttpRequest request, int maxBytes)
    {
        if (request.ContentLength > maxBytes) return (null, null, Results.StatusCode(StatusCodes.Status413PayloadTooLarge));

        using var memory = new MemoryStream();
        var buffer = new byte[16 * 1024];
        int read;
        while ((read = await request.Body.ReadAsync(buffer)) > 0)
        {
            if (memory.Length + read > maxBytes) return (null, null, Results.StatusCode(StatusCodes.Status413PayloadTooLarge));
            memory.Write(buffer, 0, read);
        }
        if (memory.Length < MinAudioBytes) return (null, null, Results.BadRequest("That recording is empty."));

        var bytes = memory.ToArray();
        var type = SniffAudio(bytes);
        return type is null
            ? (null, null, Results.BadRequest("That isn't a supported audio recording."))
            : (bytes, type, null);
    }

    public static string? SniffAudio(ReadOnlySpan<byte> b)
    {
        if (b.Length >= 4 && b[0] == 0x1A && b[1] == 0x45 && b[2] == 0xDF && b[3] == 0xA3) return "audio/webm";
        if (b.Length >= 12 && b[4] == (byte)'f' && b[5] == (byte)'t' && b[6] == (byte)'y' && b[7] == (byte)'p') return "audio/mp4";
        if (b.Length >= 4 && b[0] == (byte)'O' && b[1] == (byte)'g' && b[2] == (byte)'g' && b[3] == (byte)'S') return "audio/ogg";
        return null;
    }
}

public record ReactionRequest(string? Kind);
public record ReportRequest(string? TargetType, string? TargetId, string? Reason);

// Caps that keep one person, or one network, from filling the database. Set under "VoiceVent" in appsettings.
public class VentLimits
{
    public int ClipsPerDay { get; set; } = 15;
    public int ClipsPerDayPerNetwork { get; set; } = 40;
    public int RepliesPerDay { get; set; } = 40;
    public int RepliesPerDayPerNetwork { get; set; } = 100;
    public int RepliesPerClip { get; set; } = 50;
    public int RepliesPerClipPerPerson { get; set; } = 3;
    public int ReportsPerDayPerNetwork { get; set; } = 30;
    public int MaxActiveClips { get; set; } = 3000;
}

// Turns a visitor's IP address into a keyed hash, so limits and reports can tell networks apart
// without the database ever holding an IP address.
public class IpHasher(byte[] secret)
{
    public string Hash(HttpContext http)
    {
        var ip = http.Connection.RemoteIpAddress?.ToString() ?? "unknown";
        return Convert.ToHexString(HMACSHA256.HashData(secret, Encoding.UTF8.GetBytes(ip)))[..32];
    }
}

// Deletes everything older than 24 hours, every 10 minutes.
public class VentCleanup(IServiceScopeFactory scopes, TimeProvider clock, ILogger<VentCleanup> log) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromMinutes(10), clock);
        do
        {
            try { await RunOnceAsync(stoppingToken); }
            catch (Exception e) when (e is not OperationCanceledException) { log.LogWarning(e, "Voice Vent cleanup failed"); }
        } while (await timer.WaitForNextTickAsync(stoppingToken));
    }

    public async Task RunOnceAsync(CancellationToken cancel = default)
    {
        using var scope = scopes.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<LaunchpadDb>();
        var now = clock.GetUtcNow().UtcDateTime;
        // Deleting a clip deletes its audio, replies (and their audio) and reactions through the database's cascade.
        await db.VentClips.Where(c => c.ExpiresAt <= now).ExecuteDeleteAsync(cancel);
        var stale = now - VoiceVent.Lifetime - VoiceVent.Lifetime;
        await db.VentReports.Where(r => r.CreatedAt <= stale).ExecuteDeleteAsync(cancel);
    }
}
