using System.Net;
using System.Net.Http.Json;
using System.Text;
using Microsoft.Data.Sqlite;

namespace Launchpad.Api.Tests;

public class CommunityTests : IDisposable
{
    private readonly ApiFactory _api = new();

    public void Dispose() => _api.Dispose();

    private static object CivicPost(string title = "Big pothole near bus stop", bool showName = false, string? photo = null,
        string? thumb = null) => new
    {
        board = "civic",
        category = "pothole",
        title,
        body = "Two-wheelers fall here at night.",
        district = "Hyderabad",
        area = "Ameerpet",
        latitude = 17.43751234,
        longitude = 78.44829876,
        showName,
        photo,
        thumb,
    };

    private static async Task<PostResponse> CreateAsync(HttpClient client, object post)
    {
        var response = await client.PostAsJsonAsync("/api/community/posts", post);
        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        return (await response.Content.ReadFromJsonAsync<PostResponse>())!;
    }

    private static Task<PostPage?> ListAsync(HttpClient client, string query = "board=civic") =>
        client.GetFromJsonAsync<PostPage>($"/api/community/posts?{query}");

    // A tiny fake JPEG: start, JFIF header, EXIF block with a "GPS" secret, image data, end.
    private static byte[] JpegWithExif()
    {
        var bytes = new List<byte> { 0xFF, 0xD8 };
        bytes.AddRange([0xFF, 0xE0, 0x00, 0x07, (byte)'J', (byte)'F', (byte)'I', (byte)'F', 0x00]);
        var exif = Encoding.ASCII.GetBytes("Exif\0\0GPS-17.4375-78.4482");
        bytes.AddRange([0xFF, 0xE1, 0x00, (byte)(exif.Length + 2)]);
        bytes.AddRange(exif);
        bytes.AddRange([0xFF, 0xDA, 0x00, 0x02, 0x11, 0x22, 0x33, 0xFF, 0xD9]);
        return [.. bytes];
    }

    // ---------- Reading ----------

    [Fact]
    public async Task Anyone_can_read_the_boards_without_signing_in()
    {
        var page = await ListAsync(_api.CreateClient());

        Assert.Empty(page!.Posts);
        Assert.False(page.HasMore);
    }

    [Fact]
    public async Task An_unknown_board_is_rejected()
    {
        var response = await _api.CreateClient().GetAsync("/api/community/posts?board=secret");

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Posting_needs_sign_in()
    {
        var response = await _api.CreateClient().PostAsJsonAsync("/api/community/posts", CivicPost());

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    // ---------- Posting ----------

    [Fact]
    public async Task A_posted_issue_is_listed_for_everyone_with_a_rounded_location()
    {
        var author = await _api.SignedInClientAsync("google-a", "Ravi Kumar");
        await CreateAsync(author, CivicPost());

        var post = Assert.Single((await ListAsync(_api.CreateClient()))!.Posts);

        Assert.Equal(("Big pothole near bus stop", "Hyderabad", "Ameerpet"), (post.Title, post.District, post.Area));
        Assert.Equal((17.4375, 78.4483), (post.Latitude, post.Longitude));
        Assert.False(post.Mine);
        Assert.False(post.Resolved);
    }

    [Fact]
    public async Task Posts_are_anonymous_unless_the_author_chooses_to_show_their_first_name()
    {
        var author = await _api.SignedInClientAsync("google-a", "Ravi Kumar");
        await CreateAsync(author, CivicPost("Anonymous post"));
        await CreateAsync(author, CivicPost("Named post", showName: true));

        var json = await _api.CreateClient().GetStringAsync("/api/community/posts?board=civic");
        var posts = (await ListAsync(_api.CreateClient()))!.Posts;

        Assert.Equal("Ravi", posts.Single(p => p.Title == "Named post").Author);
        Assert.Null(posts.Single(p => p.Title == "Anonymous post").Author);
        Assert.DoesNotContain("example.com", json); // never the email
        Assert.DoesNotContain("Kumar", json);
    }

    [Theory]
    [InlineData("civic", "pothole", null, "Pick the district")]
    [InlineData("civic", "teleport", "Hyderabad", "Pick a category")]
    [InlineData("civic", "pothole", "Atlantis", "Pick a district from the list")]
    [InlineData("help", "pothole", null, "Pick a category")]
    public async Task Invalid_posts_are_rejected_with_a_reason(string board, string category, string? district, string reason)
    {
        var client = await _api.SignedInClientAsync("google-a");

        var response = await client.PostAsJsonAsync("/api/community/posts",
            new { board, category, title = "Some title", body = "Some text", district });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Contains(reason, await response.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task A_location_outside_Telangana_is_rejected()
    {
        var client = await _api.SignedInClientAsync("google-a");

        var response = await client.PostAsJsonAsync("/api/community/posts", new
        {
            board = "civic", category = "streetlight", title = "Dark street", body = "No lights", district = "Hyderabad",
            latitude = 28.61, longitude = 77.20, // Delhi
        });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Help_posts_never_store_a_map_location()
    {
        var client = await _api.SignedInClientAsync("google-a");

        var post = await CreateAsync(client, new
        {
            board = "help", category = "need-help", title = "Need school books", body = "For my daughter, class 8.",
            latitude = 17.43, longitude = 78.44,
        });

        Assert.Null(post.Latitude);
        Assert.Null(post.District);
    }

    [Fact]
    public async Task A_user_can_post_five_times_a_day()
    {
        var client = await _api.SignedInClientAsync("google-a");
        for (var i = 0; i < Community.DailyPostLimit; i++)
            await CreateAsync(client, CivicPost($"Issue number {i}"));

        var response = await client.PostAsJsonAsync("/api/community/posts", CivicPost("One too many"));

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    // ---------- Photos ----------

    [Fact]
    public async Task A_photo_is_served_without_its_hidden_location_data()
    {
        var client = await _api.SignedInClientAsync("google-a");
        var post = await CreateAsync(client, CivicPost(photo: Convert.ToBase64String(JpegWithExif())));

        var response = await _api.CreateClient().GetAsync($"/api/community/posts/{post.Id}/photo");
        var bytes = await response.Content.ReadAsByteArrayAsync();

        Assert.True(post.HasPhoto);
        Assert.Equal("image/jpeg", response.Content.Headers.ContentType?.MediaType);
        Assert.Equal([0xFF, 0xD8], bytes[..2]);
        Assert.DoesNotContain("GPS", Encoding.ASCII.GetString(bytes));
        Assert.Contains("JFIF", Encoding.ASCII.GetString(bytes));
    }

    [Fact]
    public async Task A_photo_that_is_not_a_jpeg_is_rejected()
    {
        var client = await _api.SignedInClientAsync("google-a");
        var png = Convert.ToBase64String([0x89, (byte)'P', (byte)'N', (byte)'G', 0, 0, 0, 0]);

        var response = await client.PostAsJsonAsync("/api/community/posts", CivicPost(photo: png));

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task A_photo_over_the_size_limit_is_rejected()
    {
        var client = await _api.SignedInClientAsync("google-a");
        var huge = new byte[Community.MaxPhotoBytes + 10];
        JpegWithExif().CopyTo(huge, 0);

        var response = await client.PostAsJsonAsync("/api/community/posts", CivicPost(photo: Convert.ToBase64String(huge)));

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public void Metadata_stripping_rejects_broken_files()
    {
        Assert.Null(Community.StripJpegMetadata([0xFF, 0xD8, 0x12, 0x34]));
        Assert.Null(Community.StripJpegMetadata(Encoding.ASCII.GetBytes("<svg onload=alert(1)>")));
    }

    // ---------- Me too ----------

    [Fact]
    public async Task Me_too_toggles_and_top_sort_puts_the_most_supported_issue_first()
    {
        var author = await _api.SignedInClientAsync("google-a");
        await CreateAsync(author, CivicPost("Quiet issue"));
        var popular = await CreateAsync(author, CivicPost("Popular issue"));
        var b = await _api.SignedInClientAsync("google-b");
        var c = await _api.SignedInClientAsync("google-c");

        await b.PostAsync($"/api/community/posts/{popular.Id}/me-too", null);
        var second = await (await c.PostAsync($"/api/community/posts/{popular.Id}/me-too", null))
            .Content.ReadFromJsonAsync<MeTooResponse>();
        var undone = await (await c.PostAsync($"/api/community/posts/{popular.Id}/me-too", null))
            .Content.ReadFromJsonAsync<MeTooResponse>();
        var top = (await ListAsync(b, "board=civic&sort=top"))!.Posts;

        Assert.Equal(new MeTooResponse(true, 2), second);
        Assert.Equal(new MeTooResponse(false, 1), undone);
        Assert.Equal("Popular issue", top[0].Title);
        Assert.True(top[0].MeToo); // b supports it
        Assert.Equal(1, top[0].MeTooCount);
    }

    // ---------- Replies ----------

    [Fact]
    public async Task Replies_show_on_the_post_and_only_their_author_can_delete_them()
    {
        var author = await _api.SignedInClientAsync("google-a");
        var post = await CreateAsync(author, new { board = "help", category = "idea", title = "Free tuition idea", body = "Weekend classes" });
        var helper = await _api.SignedInClientAsync("google-b", "Sita Devi");

        var reply = await (await helper.PostAsJsonAsync($"/api/community/posts/{post.Id}/replies",
            new { kind = "offer", body = "I can teach maths on Sundays.", showName = true }))
            .Content.ReadFromJsonAsync<ReplyResponse>();
        var detail = await _api.CreateClient().GetFromJsonAsync<PostDetail>($"/api/community/posts/{post.Id}");
        var authorDelete = await author.DeleteAsync($"/api/community/replies/{reply!.Id}");
        var helperDelete = await helper.DeleteAsync($"/api/community/replies/{reply.Id}");

        var shown = Assert.Single(detail!.Replies);
        Assert.Equal(("offer", "Sita"), (shown.Kind, shown.Author));
        Assert.Equal(1, detail.Post.ReplyCount);
        Assert.Equal(HttpStatusCode.Forbidden, authorDelete.StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, helperDelete.StatusCode);
    }

    // ---------- Fixed / solved ----------

    [Fact]
    public async Task Only_the_author_can_mark_an_issue_fixed_and_the_filter_finds_it()
    {
        var author = await _api.SignedInClientAsync("google-a");
        var post = await CreateAsync(author, CivicPost());
        var other = await _api.SignedInClientAsync("google-b");

        var otherTry = await other.PostAsJsonAsync($"/api/community/posts/{post.Id}/resolved", new { resolved = true });
        var authorTry = await author.PostAsJsonAsync($"/api/community/posts/{post.Id}/resolved", new { resolved = true });

        Assert.Equal(HttpStatusCode.Forbidden, otherTry.StatusCode);
        Assert.Equal(HttpStatusCode.OK, authorTry.StatusCode);
        Assert.Single((await ListAsync(other, "board=civic&status=resolved"))!.Posts);
        Assert.Empty((await ListAsync(other, "board=civic&status=open"))!.Posts);
    }

    // ---------- Reports and admins ----------

    [Fact]
    public async Task Three_reports_hide_a_post_and_its_photo_until_an_admin_restores_it()
    {
        var author = await _api.SignedInClientAsync("google-a");
        var post = await CreateAsync(author, CivicPost(photo: Convert.ToBase64String(JpegWithExif())));
        foreach (var reporter in new[] { "google-b", "google-c", "google-d" })
        {
            var client = await _api.SignedInClientAsync(reporter);
            var report = await client.PostAsJsonAsync($"/api/community/posts/{post.Id}/report", new { reason = "scam" });
            Assert.Equal(HttpStatusCode.NoContent, report.StatusCode);
        }
        var anonymous = _api.CreateClient();

        Assert.Empty((await ListAsync(anonymous))!.Posts);
        Assert.Equal(HttpStatusCode.NotFound, (await anonymous.GetAsync($"/api/community/posts/{post.Id}")).StatusCode);
        Assert.Equal(HttpStatusCode.NotFound, (await anonymous.GetAsync($"/api/community/posts/{post.Id}/photo")).StatusCode);

        var admin = await _api.SignedInClientAsync(ApiFactory.AdminGoogleId);
        var hidden = await admin.GetFromJsonAsync<HiddenList>("/api/community/admin/hidden");
        Assert.Equal(post.Id, Assert.Single(hidden!.Posts).Id);

        await admin.PostAsJsonAsync($"/api/community/admin/posts/{post.Id}/hidden", new { hidden = false });
        var lateReporter = await _api.SignedInClientAsync("google-e");
        await lateReporter.PostAsJsonAsync($"/api/community/posts/{post.Id}/report", new { reason = "spam" });

        Assert.Single((await ListAsync(anonymous))!.Posts); // reviewed by an admin, so reports no longer hide it
    }

    [Fact]
    public async Task Reporting_the_same_post_twice_counts_once()
    {
        var author = await _api.SignedInClientAsync("google-a");
        var post = await CreateAsync(author, CivicPost());
        var reporter = await _api.SignedInClientAsync("google-b");

        for (var i = 0; i < 3; i++)
            await reporter.PostAsJsonAsync($"/api/community/posts/{post.Id}/report", new { reason = "spam" });

        Assert.Single((await ListAsync(reporter))!.Posts);
    }

    [Fact]
    public async Task Ordinary_users_cannot_use_admin_endpoints()
    {
        var client = await _api.SignedInClientAsync("google-a");

        Assert.Equal(HttpStatusCode.Forbidden, (await client.GetAsync("/api/community/admin/hidden")).StatusCode);
        Assert.False((await client.GetFromJsonAsync<CommunityMe>("/api/community/me"))!.IsAdmin);
    }

    [Fact]
    public async Task The_author_or_an_admin_can_delete_a_post_but_nobody_else()
    {
        var author = await _api.SignedInClientAsync("google-a");
        var first = await CreateAsync(author, CivicPost("First"));
        var second = await CreateAsync(author, CivicPost("Second"));
        await author.PostAsJsonAsync($"/api/community/posts/{first.Id}/replies", new { kind = "suggestion", body = "Call 1912" });
        var stranger = await _api.SignedInClientAsync("google-b");
        var admin = await _api.SignedInClientAsync(ApiFactory.AdminGoogleId);

        Assert.Equal(HttpStatusCode.Forbidden, (await stranger.DeleteAsync($"/api/community/posts/{first.Id}")).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await author.DeleteAsync($"/api/community/posts/{first.Id}")).StatusCode);
        Assert.Equal(HttpStatusCode.NoContent, (await admin.DeleteAsync($"/api/community/posts/{second.Id}")).StatusCode);
        Assert.Empty((await ListAsync(stranger))!.Posts);
    }

    // ---------- Duplicates ----------

    [Fact]
    public async Task Posting_the_same_issue_twice_is_refused()
    {
        var client = await _api.SignedInClientAsync("google-a");
        await CreateAsync(client, CivicPost("Big pothole near bus stop"));

        var again = await client.PostAsJsonAsync("/api/community/posts", CivicPost("big pothole, near bus stop!"));

        Assert.Equal(HttpStatusCode.BadRequest, again.StatusCode);
        Assert.Contains("already posted", await again.Content.ReadAsStringAsync());
    }

    [Fact]
    public async Task Similar_open_issues_nearby_or_with_matching_words_are_suggested()
    {
        var a = await _api.SignedInClientAsync("google-a");
        var nearby = await CreateAsync(a, CivicPost("Crater outside school gate")); // at 17.4375, 78.4483
        var sameWords = await CreateAsync(a, new
        {
            board = "civic", category = "pothole", title = "Pothole at Ameerpet metro pillar 1032", body = "Deep",
            district = "Hyderabad", area = "Ameerpet",
        });
        var fixedOne = await CreateAsync(a, CivicPost("Old fixed pothole"));
        await a.PostAsJsonAsync($"/api/community/posts/{fixedOne.Id}/resolved", new { resolved = true });
        await CreateAsync(a, new
        {
            board = "civic", category = "pothole", title = "Pothole in Warangal", body = "Deep", district = "Warangal",
        });
        var b = await _api.SignedInClientAsync("google-b");

        var byLocation = await b.GetFromJsonAsync<List<SimilarResponse>>(
            "/api/community/similar?category=pothole&district=Hyderabad&latitude=17.4380&longitude=78.4485&title=Hole");
        var byWords = await b.GetFromJsonAsync<List<SimilarResponse>>(
            "/api/community/similar?category=pothole&district=Hyderabad&title=metro%20pillar%20pothole&area=Somewhere");
        var otherKind = await b.GetFromJsonAsync<List<SimilarResponse>>(
            "/api/community/similar?category=streetlight&district=Hyderabad&latitude=17.4380&longitude=78.4485");

        var near = Assert.Single(byLocation!);
        Assert.Equal(nearby.Id, near.Post.Id);
        Assert.InRange(near.DistanceMeters!.Value, 40, 80);
        Assert.Equal(sameWords.Id, Assert.Single(byWords!).Post.Id);
        Assert.Empty(otherKind!);
    }

    // ---------- "It's fixed" ----------

    [Fact]
    public async Task Two_people_saying_its_fixed_mark_the_issue_fixed()
    {
        var author = await _api.SignedInClientAsync("google-a");
        var post = await CreateAsync(author, CivicPost());
        var b = await _api.SignedInClientAsync("google-b");
        var c = await _api.SignedInClientAsync("google-c");

        var authorVote = await author.PostAsync($"/api/community/posts/{post.Id}/fixed-vote", null);
        var first = await (await b.PostAsync($"/api/community/posts/{post.Id}/fixed-vote", null)).Content.ReadFromJsonAsync<FixVoteResponse>();
        var second = await (await c.PostAsync($"/api/community/posts/{post.Id}/fixed-vote", null)).Content.ReadFromJsonAsync<FixVoteResponse>();
        var listed = Assert.Single((await ListAsync(b, "board=civic&status=resolved"))!.Posts);

        Assert.Equal(HttpStatusCode.BadRequest, authorVote.StatusCode); // the author marks it directly
        Assert.Equal(new FixVoteResponse(true, 1, false), first);
        Assert.Equal(new FixVoteResponse(true, 2, true), second);
        Assert.NotNull(listed.ResolvedAt);
        Assert.True(listed.FixVote);
    }

    [Fact]
    public async Task Reopening_an_issue_clears_its_fixed_votes()
    {
        var author = await _api.SignedInClientAsync("google-a");
        var post = await CreateAsync(author, CivicPost());
        foreach (var voter in new[] { "google-b", "google-c" })
            await (await _api.SignedInClientAsync(voter)).PostAsync($"/api/community/posts/{post.Id}/fixed-vote", null);

        await author.PostAsJsonAsync($"/api/community/posts/{post.Id}/resolved", new { resolved = false });
        var reopened = Assert.Single((await ListAsync(author))!.Posts);

        Assert.False(reopened.Resolved);
        Assert.Equal(0, reopened.FixVoteCount);
        Assert.Null(reopened.ResolvedAt);
    }

    [Fact]
    public async Task Help_posts_cannot_get_fixed_votes()
    {
        var author = await _api.SignedInClientAsync("google-a");
        var post = await CreateAsync(author, new { board = "help", category = "idea", title = "Library idea", body = "Books" });
        var b = await _api.SignedInClientAsync("google-b");

        var vote = await b.PostAsync($"/api/community/posts/{post.Id}/fixed-vote", null);

        Assert.Equal(HttpStatusCode.BadRequest, vote.StatusCode);
    }

    // ---------- Security and limits ----------

    [Fact]
    public async Task Google_accounts_with_unverified_emails_cannot_sign_in()
    {
        var response = await _api.CreateClient().PostAsJsonAsync("/api/auth/google",
            new { credential = FakeGoogle.Credential("unverified-x", "Mallory") });

        Assert.Equal(HttpStatusCode.Unauthorized, response.StatusCode);
    }

    [Fact]
    public async Task Too_many_changes_in_a_minute_are_slowed_down()
    {
        var author = await _api.SignedInClientAsync("google-a");
        var post = await CreateAsync(author, CivicPost());
        var b = await _api.SignedInClientAsync("google-b");

        var statuses = new List<HttpStatusCode>();
        for (var i = 0; i <= Community.WritesPerMinute; i++)
            statuses.Add((await b.PostAsync($"/api/community/posts/{post.Id}/me-too", null)).StatusCode);

        Assert.All(statuses.Take(Community.WritesPerMinute), status => Assert.Equal(HttpStatusCode.OK, status));
        Assert.Equal(HttpStatusCode.TooManyRequests, statuses[^1]);
        Assert.Equal(HttpStatusCode.OK, (await author.PostAsync($"/api/community/posts/{post.Id}/me-too", null)).StatusCode);
    }

    [Fact]
    public async Task People_cannot_report_their_own_post()
    {
        var author = await _api.SignedInClientAsync("google-a");
        var post = await CreateAsync(author, CivicPost());

        var response = await author.PostAsJsonAsync($"/api/community/posts/{post.Id}/report", new { reason = "spam" });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }

    [Fact]
    public async Task Search_treats_percent_and_underscore_as_plain_text()
    {
        var author = await _api.SignedInClientAsync("google-a");
        await CreateAsync(author, CivicPost("Road 100% broken"));
        await CreateAsync(author, CivicPost("Road 1000 broken"));

        var found = (await ListAsync(author, "board=civic&q=100%25"))!.Posts;
        var tooLong = await author.GetAsync($"/api/community/posts?board=civic&q={new string('x', 101)}");
        var farPage = await author.GetAsync("/api/community/posts?board=civic&page=99999999");

        Assert.Equal("Road 100% broken", Assert.Single(found).Title);
        Assert.Equal(HttpStatusCode.BadRequest, tooLong.StatusCode);
        Assert.Equal(HttpStatusCode.OK, farPage.StatusCode);
    }

    [Fact]
    public async Task A_hidden_reply_stops_counting_on_its_post()
    {
        var author = await _api.SignedInClientAsync("google-a");
        var post = await CreateAsync(author, CivicPost());
        var spammer = await _api.SignedInClientAsync("google-s");
        var reply = await (await spammer.PostAsJsonAsync($"/api/community/posts/{post.Id}/replies",
            new { kind = "offer", body = "Send 500 rupees by UPI and I will fix it" })).Content.ReadFromJsonAsync<ReplyResponse>();

        foreach (var reporter in new[] { "google-b", "google-c", "google-d" })
            await (await _api.SignedInClientAsync(reporter))
                .PostAsJsonAsync($"/api/community/replies/{reply!.Id}/report", new { reason = "scam" });
        var detail = await _api.CreateClient().GetFromJsonAsync<PostDetail>($"/api/community/posts/{post.Id}");

        Assert.Empty(detail!.Replies);
        Assert.Equal(0, detail.Post.ReplyCount);
    }

    [Fact]
    public async Task The_list_thumbnail_is_served_separately_and_cleaned_too()
    {
        var client = await _api.SignedInClientAsync("google-a");
        var thumb = JpegWithExif().Concat(Encoding.ASCII.GetBytes("THUMB")).ToArray();
        var post = await CreateAsync(client, CivicPost(
            photo: Convert.ToBase64String(JpegWithExif()), thumb: Convert.ToBase64String(thumb)));

        var response = await _api.CreateClient().GetAsync($"/api/community/posts/{post.Id}/photo?size=thumb");
        var text = Encoding.ASCII.GetString(await response.Content.ReadAsByteArrayAsync());

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        Assert.DoesNotContain("GPS", text);
        Assert.DoesNotContain("THUMB", text); // data hidden after the end of the picture is dropped
        Assert.Contains("sandbox", response.Headers.GetValues("Content-Security-Policy").Single());
    }

    // ---------- Upgrading the live database ----------

    [Fact]
    public async Task An_existing_database_from_the_previous_version_gets_the_new_tables_and_keeps_its_data()
    {
        // The schema the live site's database was created with, before the Community tab.
        using (var connection = new SqliteConnection($"Data Source={_api.DatabasePath}"))
        {
            connection.Open();
            using var command = connection.CreateCommand();
            command.CommandText = """
                CREATE TABLE "Users" ("Id" INTEGER NOT NULL CONSTRAINT "PK_Users" PRIMARY KEY AUTOINCREMENT,
                    "GoogleId" TEXT NOT NULL, "Email" TEXT NOT NULL, "Name" TEXT NOT NULL, "PictureUrl" TEXT NULL, "CreatedAt" TEXT NOT NULL);
                CREATE TABLE "PrivateLinks" ("Id" INTEGER NOT NULL CONSTRAINT "PK_PrivateLinks" PRIMARY KEY AUTOINCREMENT,
                    "UserId" INTEGER NOT NULL, "Name" TEXT NOT NULL, "Url" TEXT NOT NULL, "CreatedAt" TEXT NOT NULL,
                    CONSTRAINT "FK_PrivateLinks_Users_UserId" FOREIGN KEY ("UserId") REFERENCES "Users" ("Id") ON DELETE CASCADE);
                CREATE TABLE "SearchHistory" ("Id" INTEGER NOT NULL CONSTRAINT "PK_SearchHistory" PRIMARY KEY AUTOINCREMENT,
                    "UserId" INTEGER NOT NULL, "Engine" TEXT NOT NULL, "Query" TEXT NOT NULL, "SearchedAt" TEXT NOT NULL,
                    CONSTRAINT "FK_SearchHistory_Users_UserId" FOREIGN KEY ("UserId") REFERENCES "Users" ("Id") ON DELETE CASCADE);
                CREATE INDEX "IX_PrivateLinks_UserId" ON "PrivateLinks" ("UserId");
                CREATE INDEX "IX_SearchHistory_UserId_SearchedAt" ON "SearchHistory" ("UserId", "SearchedAt");
                CREATE UNIQUE INDEX "IX_Users_GoogleId" ON "Users" ("GoogleId");
                INSERT INTO "Users" ("GoogleId", "Email", "Name", "CreatedAt") VALUES ('google-old', 'old@example.com', 'Old User', '2026-11-01 10:00:00');
                INSERT INTO "PrivateLinks" ("UserId", "Name", "Url", "CreatedAt") VALUES (1, 'Bank', 'https://bank.example/', '2026-11-01 10:00:00');
                """;
            command.ExecuteNonQuery();
        }
        SqliteConnection.ClearAllPools();

        var client = await _api.SignedInClientAsync("google-old", "Old User"); // starts the API on that file
        var links = await client.GetFromJsonAsync<List<LinkResponse>>("/api/private-links");
        await CreateAsync(client, CivicPost());

        Assert.Equal("Bank", Assert.Single(links!).Name);
        Assert.Single((await ListAsync(client))!.Posts);
    }
}

public record PostResponse(
    int Id, string Board, string Category, string Title, string Body, string? District, string? Area,
    double? Latitude, double? Longitude, string? Author, bool HasPhoto, bool Resolved, DateTime? ResolvedAt, bool Hidden,
    int MeTooCount, int ReplyCount, int FixVoteCount, bool MeToo, bool FixVote, bool Mine, DateTime CreatedAt);
public record SimilarResponse(PostResponse Post, int? DistanceMeters);
public record FixVoteResponse(bool FixVote, int FixVoteCount, bool Resolved);
public record PostPage(List<PostResponse> Posts, bool HasMore);
public record ReplyResponse(int Id, string Kind, string Body, string? Author, bool Hidden, bool Mine, DateTime CreatedAt);
public record PostDetail(PostResponse Post, List<ReplyResponse> Replies);
public record MeTooResponse(bool MeToo, int MeTooCount);
public record HiddenList(List<PostResponse> Posts);
public record CommunityMe(bool IsAdmin);
