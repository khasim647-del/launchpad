using System.Security.Claims;
using System.Text.RegularExpressions;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;

namespace Launchpad.Api;

// The Community tab: Telangana civic issues and the help board.
// Anyone can read. Posting, replying, "me too", "it's fixed" and reporting need a signed-in user.
// The site never handles money: people only post, reply and offer help.
public static partial class Community
{
    public const int PageSize = 20;
    public const int MaxPage = 250;
    public const int DailyPostLimit = 5;
    public const int DailyReplyLimit = 30;
    public const int DailyReportLimit = 50;
    public const int HideAfterReports = 3; // different people reporting the same item hides it
    public const int FixVotesToClose = 2; // different people saying "it's fixed" marks a civic issue fixed
    public const int MaxPhotoBytes = 1_500_000;
    public const int MaxThumbBytes = 150_000;
    public const int MaxPostRequestBytes = 2_500_000; // photo + thumbnail as base64, plus the text
    public const int WritesPerMinute = 30; // per user, on top of the daily limits
    public const double SameSpotMeters = 200;
    const string WritePolicy = "community-writes";

    public static readonly string[] Districts =
    [
        "Adilabad", "Bhadradri Kothagudem", "Hanumakonda", "Hyderabad", "Jagtial", "Jangaon",
        "Jayashankar Bhupalpally", "Jogulamba Gadwal", "Kamareddy", "Karimnagar", "Khammam",
        "Kumuram Bheem Asifabad", "Mahabubabad", "Mahabubnagar", "Mancherial", "Medak",
        "Medchal-Malkajgiri", "Mulugu", "Nagarkurnool", "Nalgonda", "Narayanpet", "Nirmal",
        "Nizamabad", "Peddapalli", "Rajanna Sircilla", "Ranga Reddy", "Sangareddy", "Siddipet",
        "Suryapet", "Vikarabad", "Wanaparthy", "Warangal", "Yadadri Bhuvanagiri",
    ];

    public static readonly Dictionary<string, string[]> Categories = new()
    {
        ["civic"] = ["pothole", "dangerous-road", "no-signboard", "streetlight", "power", "water-drainage", "garbage", "other"],
        ["help"] = ["need-help", "offer-help", "idea"],
    };

    static readonly string[] ReplyKinds = ["suggestion", "offer"];
    static readonly string[] ReportReasons = ["spam", "abusive", "scam", "personal-info", "false", "other"];

    // Words too common to tell two reports apart.
    static readonly HashSet<string> CommonWords =
    [
        "the", "and", "near", "road", "street", "on", "in", "at", "of", "to", "a", "is", "for", "no", "not",
        "with", "from", "this", "that", "there", "here", "very", "big", "lane", "main", "opp", "opposite",
    ];

    // Each signed-in user may make a burst of changes, then has to slow down.
    public static void AddCommunityRateLimits(this IServiceCollection services) =>
        services.AddRateLimiter(options =>
        {
            options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
            options.AddPolicy(WritePolicy, http => RateLimitPartition.GetFixedWindowLimiter(
                http.User.FindFirstValue("sub") ?? "anonymous",
                _ => new FixedWindowRateLimiterOptions { PermitLimit = WritesPerMinute, Window = TimeSpan.FromMinutes(1) }));
        });

    public static void MapCommunity(this WebApplication app, string[] adminEmails)
    {
        var admins = adminEmails.Select(e => e.Trim().ToLowerInvariant()).Where(e => e != "").ToHashSet();

        async Task<bool> IsAdmin(LaunchpadDb db, int? userId) =>
            userId is int id && admins.Count > 0
            && await db.Users.Where(u => u.Id == id).Select(u => u.Email).SingleOrDefaultAsync() is string email
            && admins.Contains(email.ToLowerInvariant());

        var community = app.MapGroup("/api/community");
        var signedIn = app.MapGroup("/api/community").RequireAuthorization();
        var writes = app.MapGroup("/api/community").RequireAuthorization().RequireRateLimiting(WritePolicy);

        // ---------- Reading (open to everyone) ----------

        community.MapGet("/posts", async (
            string? board, string? category, string? district, string? status, string? sort, string? q, int? page,
            ClaimsPrincipal principal, LaunchpadDb db) =>
        {
            if (board is null || !Categories.ContainsKey(board))
                return Results.BadRequest("Board must be civic or help.");
            if (q?.Length > 100) return Results.BadRequest("Search text must be at most 100 characters.");
            var pageNumber = Math.Clamp(page ?? 1, 1, MaxPage);

            var userId = OptionalUserId(principal);
            var posts = db.Posts.Where(p => p.Board == board && !p.Hidden);
            if (!string.IsNullOrEmpty(category)) posts = posts.Where(p => p.Category == category);
            if (!string.IsNullOrEmpty(district)) posts = posts.Where(p => p.District == district);
            if (status == "open") posts = posts.Where(p => !p.Resolved);
            if (status == "resolved") posts = posts.Where(p => p.Resolved);
            if (!string.IsNullOrWhiteSpace(q))
            {
                // % and _ are wildcards in LIKE; escape them so they match themselves.
                var pattern = "%" + q.Trim().Replace("\\", "\\\\").Replace("%", "\\%").Replace("_", "\\_") + "%";
                posts = posts.Where(p => EF.Functions.Like(p.Title, pattern, "\\") || EF.Functions.Like(p.Body, pattern, "\\")
                                         || (p.Area != null && EF.Functions.Like(p.Area, pattern, "\\")));
            }

            posts = sort == "top"
                ? posts.OrderByDescending(p => p.MeTooCount).ThenByDescending(p => p.Id)
                : posts.OrderByDescending(p => p.Id);

            var found = await Project(posts.Skip((pageNumber - 1) * PageSize).Take(PageSize + 1), db, userId).ToListAsync();
            return Results.Ok(new { posts = found.Take(PageSize), hasMore = found.Count > PageSize && pageNumber < MaxPage });
        });

        community.MapGet("/posts/{id:int}", async (int id, ClaimsPrincipal principal, LaunchpadDb db) =>
        {
            var userId = OptionalUserId(principal);
            var isAdmin = await IsAdmin(db, userId);
            var post = await Project(db.Posts.Where(p => p.Id == id && (!p.Hidden || isAdmin)), db, userId).SingleOrDefaultAsync();
            if (post is null) return Results.NotFound();

            var replies = await db.Replies
                .Where(r => r.PostId == id && (!r.Hidden || isAdmin))
                .OrderBy(r => r.Id)
                .Take(500)
                .Select(r => new ReplyDto(r.Id, r.Kind, r.Body, r.AuthorName, r.Hidden, r.UserId == userId, r.CreatedAt))
                .ToListAsync();
            return Results.Ok(new { post, replies });
        });

        community.MapGet("/posts/{id:int}/photo", async (int id, string? size, HttpContext http, LaunchpadDb db) =>
        {
            var photos = db.PostPhotos.Where(p => p.PostId == id && db.Posts.Any(post => post.Id == id && !post.Hidden));
            var bytes = size == "thumb"
                ? await photos.Select(p => p.Thumb ?? p.Bytes).SingleOrDefaultAsync()
                : await photos.Select(p => p.Bytes).SingleOrDefaultAsync();
            if (bytes is null) return Results.NotFound();

            var headers = http.Response.Headers;
            headers.CacheControl = "public, max-age=86400"; // a day, so a hidden photo disappears from caches soon
            headers.XContentTypeOptions = "nosniff";
            headers.ContentSecurityPolicy = "default-src 'none'; sandbox";
            return Results.File(bytes, "image/jpeg");
        });

        // ---------- Signed in ----------

        signedIn.MapGet("/me", async (ClaimsPrincipal principal, LaunchpadDb db) =>
            Results.Ok(new { isAdmin = await IsAdmin(db, UserId(principal)) }));

        // Open civic issues that may be the same one someone is about to report:
        // same kind and district, and either within 200 m or with a matching title or area.
        signedIn.MapGet("/similar", async (
            string? category, string? district, double? latitude, double? longitude, string? title, string? area,
            ClaimsPrincipal principal, LaunchpadDb db) =>
        {
            if (string.IsNullOrEmpty(category) || string.IsNullOrEmpty(district)) return Results.Ok(Array.Empty<object>());

            var since = DateTime.UtcNow.AddDays(-180);
            var candidates = await db.Posts
                .Where(p => p.Board == "civic" && p.Category == category && p.District == district
                            && !p.Resolved && !p.Hidden && p.CreatedAt > since)
                .OrderByDescending(p => p.Id)
                .Take(300)
                .Select(p => new { p.Id, p.Title, p.Area, p.Latitude, p.Longitude })
                .ToListAsync();

            var wanted = Words($"{title} {area}");
            var matches = candidates
                .Select(c =>
                {
                    double? meters = latitude is double lat && longitude is double lng && c.Latitude is double cLat && c.Longitude is double cLng
                        ? DistanceMeters(lat, lng, cLat, cLng)
                        : null;
                    var shared = wanted.Intersect(Words($"{c.Title} {c.Area}")).Count();
                    var sameArea = !string.IsNullOrWhiteSpace(area) && c.Area is not null
                                   && string.Equals(Normalize(area), Normalize(c.Area), StringComparison.Ordinal);
                    var isMatch = meters <= SameSpotMeters || (meters is null or <= 2000 && (shared >= 2 || sameArea));
                    return new { c.Id, meters, score = (meters <= SameSpotMeters ? 10 : 0) + shared + (sameArea ? 2 : 0), isMatch };
                })
                .Where(m => m.isMatch)
                .OrderByDescending(m => m.score)
                .Take(5)
                .ToList();

            var ids = matches.Select(m => m.Id).ToList();
            var posts = await Project(db.Posts.Where(p => ids.Contains(p.Id)), db, UserId(principal)).ToListAsync();
            return Results.Ok(matches.Select(m => new
            {
                post = posts.Single(p => p.Id == m.Id),
                distanceMeters = m.meters is double d ? (int?)Math.Round(d) : null,
            }));
        });

        writes.MapPost("/posts", async (NewPostRequest request, ClaimsPrincipal principal, LaunchpadDb db) =>
        {
            var board = request.Board ?? "";
            if (!Categories.TryGetValue(board, out var categories))
                return Results.BadRequest("Board must be civic or help.");
            if (!categories.Contains(request.Category ?? ""))
                return Results.BadRequest("Pick a category.");

            var title = request.Title?.Trim() ?? "";
            var body = request.Body?.Trim() ?? "";
            var area = request.Area?.Trim() ?? "";
            if (title.Length is < 3 or > 100) return Results.BadRequest("Title must be 3–100 characters.");
            if (body.Length is < 1 or > 2000) return Results.BadRequest("Description must be 1–2000 characters.");
            if (area.Length > 100) return Results.BadRequest("Area must be at most 100 characters.");

            var district = string.IsNullOrWhiteSpace(request.District) ? null : request.District.Trim();
            if (district is not null && !Districts.Contains(district))
                return Results.BadRequest("Pick a district from the list.");
            if (board == "civic" && district is null)
                return Results.BadRequest("Pick the district where the problem is.");

            // A map pin is only for civic issues, and must be inside Telangana (roughly).
            double? latitude = null, longitude = null;
            if (board == "civic" && request.Latitude is double lat && request.Longitude is double lng)
            {
                if (lat is < 15.7 or > 20.0 || lng is < 77.1 or > 81.5)
                    return Results.BadRequest("That location is outside Telangana.");
                latitude = Math.Round(lat, 4);
                longitude = Math.Round(lng, 4);
            }

            byte[]? photo = null, thumb = null;
            if (!string.IsNullOrEmpty(request.Photo))
            {
                photo = DecodePhoto(request.Photo, MaxPhotoBytes);
                if (photo is null)
                    return Results.BadRequest($"The photo must be a JPEG under {MaxPhotoBytes / 1_000_000.0:0.#} MB.");
                if (!string.IsNullOrEmpty(request.Thumb))
                {
                    thumb = DecodePhoto(request.Thumb, MaxThumbBytes);
                    if (thumb is null) return Results.BadRequest("The photo preview is not a usable JPEG.");
                }
            }

            var userId = UserId(principal);
            var since = DateTime.UtcNow.AddDays(-1);
            if (await db.Posts.CountAsync(p => p.UserId == userId && p.CreatedAt > since) >= DailyPostLimit)
                return Results.BadRequest($"You can post up to {DailyPostLimit} times a day. Please try again tomorrow.");

            // The same person posting the same thing again (a double click, or a re-post).
            var lastWeek = DateTime.UtcNow.AddDays(-7);
            var recentTitles = await db.Posts
                .Where(p => p.UserId == userId && p.Board == board && p.Category == request.Category && p.District == district
                            && !p.Resolved && p.CreatedAt > lastWeek)
                .Select(p => p.Title)
                .ToListAsync();
            if (recentTitles.Any(t => Normalize(t) == Normalize(title)))
                return Results.BadRequest("You already posted this. Open your earlier post instead.");

            var post = new Post
            {
                UserId = userId,
                Board = board,
                Category = request.Category!,
                Title = title,
                Body = body,
                District = district,
                Area = area == "" ? null : area,
                Latitude = latitude,
                Longitude = longitude,
                AuthorName = request.ShowName ? await FirstName(db, userId) : null,
                HasPhoto = photo is not null,
            };
            db.Posts.Add(post);
            await db.SaveChangesAsync();
            if (photo is not null)
            {
                db.PostPhotos.Add(new PostPhoto { PostId = post.Id, Bytes = photo, Thumb = thumb });
                await db.SaveChangesAsync();
            }

            return Results.Ok(await Project(db.Posts.Where(p => p.Id == post.Id), db, userId).SingleAsync());
        }).WithMetadata(new RequestSizeLimitAttribute(MaxPostRequestBytes));

        writes.MapDelete("/posts/{id:int}", async (int id, ClaimsPrincipal principal, LaunchpadDb db) =>
        {
            var userId = UserId(principal);
            var post = await db.Posts.FindAsync(id);
            if (post is null) return Results.NotFound();
            if (post.UserId != userId && !await IsAdmin(db, userId)) return Results.Forbid();

            var replyIds = db.Replies.Where(r => r.PostId == id).Select(r => r.Id);
            await db.Reports.Where(r => (r.TargetType == "post" && r.TargetId == id)
                                        || (r.TargetType == "reply" && replyIds.Contains(r.TargetId))).ExecuteDeleteAsync();
            await db.Posts.Where(p => p.Id == id).ExecuteDeleteAsync(); // photo, replies, me-toos and fix votes go with it
            return Results.NoContent();
        });

        writes.MapPost("/posts/{id:int}/me-too", async (int id, ClaimsPrincipal principal, LaunchpadDb db) =>
        {
            var userId = UserId(principal);
            if (!await db.Posts.AnyAsync(p => p.Id == id && !p.Hidden)) return Results.NotFound();

            var removed = await db.MeToos.Where(m => m.PostId == id && m.UserId == userId).ExecuteDeleteAsync();
            if (removed == 0)
            {
                db.MeToos.Add(new MeToo { PostId = id, UserId = userId });
                try { await db.SaveChangesAsync(); }
                catch (DbUpdateException) { /* a double click already added it */ }
            }
            await db.Posts.Where(p => p.Id == id)
                .ExecuteUpdateAsync(s => s.SetProperty(p => p.MeTooCount, p => db.MeToos.Count(m => m.PostId == p.Id)));
            return Results.Ok(new
            {
                meToo = removed == 0,
                meTooCount = await db.Posts.Where(p => p.Id == id).Select(p => p.MeTooCount).SingleAsync(),
            });
        });

        // Someone other than the author says a civic issue is fixed. Enough of them mark it fixed.
        writes.MapPost("/posts/{id:int}/fixed-vote", async (int id, ClaimsPrincipal principal, LaunchpadDb db) =>
        {
            var userId = UserId(principal);
            var post = await db.Posts.SingleOrDefaultAsync(p => p.Id == id && !p.Hidden);
            if (post is null) return Results.NotFound();
            if (post.Board != "civic") return Results.BadRequest("Only civic issues can be confirmed as fixed.");
            if (post.UserId == userId) return Results.BadRequest("You posted this, so mark it fixed directly.");
            if (post.Resolved) return Results.BadRequest("This issue is already marked fixed.");

            var removed = await db.FixVotes.Where(v => v.PostId == id && v.UserId == userId).ExecuteDeleteAsync();
            if (removed == 0)
            {
                db.FixVotes.Add(new FixVote { PostId = id, UserId = userId });
                try { await db.SaveChangesAsync(); }
                catch (DbUpdateException) { /* a double click already added it */ }
            }

            post.FixVoteCount = await db.FixVotes.CountAsync(v => v.PostId == id);
            if (post.FixVoteCount >= FixVotesToClose)
            {
                post.Resolved = true;
                post.ResolvedAt = DateTime.UtcNow;
            }
            await db.SaveChangesAsync();
            return Results.Ok(new { fixVote = removed == 0, fixVoteCount = post.FixVoteCount, post.Resolved, post.ResolvedAt });
        });

        writes.MapPost("/posts/{id:int}/resolved", async (int id, ResolvedRequest request, ClaimsPrincipal principal, LaunchpadDb db) =>
        {
            var userId = UserId(principal);
            var post = await db.Posts.FindAsync(id);
            if (post is null) return Results.NotFound();
            if (post.UserId != userId && !await IsAdmin(db, userId)) return Results.Forbid();

            post.Resolved = request.Resolved;
            post.ResolvedAt = request.Resolved ? DateTime.UtcNow : null;
            if (!request.Resolved)
            {
                // Reopened: earlier "it's fixed" votes no longer count.
                await db.FixVotes.Where(v => v.PostId == id).ExecuteDeleteAsync();
                post.FixVoteCount = 0;
            }
            await db.SaveChangesAsync();
            return Results.Ok(new { resolved = post.Resolved, resolvedAt = post.ResolvedAt, fixVoteCount = post.FixVoteCount });
        });

        writes.MapPost("/posts/{id:int}/replies", async (int id, NewReplyRequest request, ClaimsPrincipal principal, LaunchpadDb db) =>
        {
            var kind = request.Kind ?? "";
            var body = request.Body?.Trim() ?? "";
            if (!ReplyKinds.Contains(kind)) return Results.BadRequest("Reply kind must be suggestion or offer.");
            if (body.Length is < 1 or > 1000) return Results.BadRequest("Reply must be 1–1000 characters.");

            var userId = UserId(principal);
            if (!await db.Posts.AnyAsync(p => p.Id == id && !p.Hidden)) return Results.NotFound();
            var since = DateTime.UtcNow.AddDays(-1);
            if (await db.Replies.CountAsync(r => r.UserId == userId && r.CreatedAt > since) >= DailyReplyLimit)
                return Results.BadRequest($"You can reply up to {DailyReplyLimit} times a day. Please try again tomorrow.");

            var reply = new Reply
            {
                PostId = id,
                UserId = userId,
                Kind = kind,
                Body = body,
                AuthorName = request.ShowName ? await FirstName(db, userId) : null,
            };
            db.Replies.Add(reply);
            await db.SaveChangesAsync();
            await UpdateReplyCount(db, id);
            return Results.Ok(new ReplyDto(reply.Id, reply.Kind, reply.Body, reply.AuthorName, false, true, reply.CreatedAt));
        });

        writes.MapDelete("/replies/{id:int}", async (int id, ClaimsPrincipal principal, LaunchpadDb db) =>
        {
            var userId = UserId(principal);
            var reply = await db.Replies.FindAsync(id);
            if (reply is null) return Results.NotFound();
            if (reply.UserId != userId && !await IsAdmin(db, userId)) return Results.Forbid();
            await db.Reports.Where(r => r.TargetType == "reply" && r.TargetId == id).ExecuteDeleteAsync();
            await db.Replies.Where(r => r.Id == id).ExecuteDeleteAsync();
            await UpdateReplyCount(db, reply.PostId);
            return Results.NoContent();
        });

        writes.MapPost("/posts/{id:int}/report", (int id, ReportRequest request, ClaimsPrincipal principal, LaunchpadDb db) =>
            ReportAsync("post", id, request, UserId(principal), db));
        writes.MapPost("/replies/{id:int}/report", (int id, ReportRequest request, ClaimsPrincipal principal, LaunchpadDb db) =>
            ReportAsync("reply", id, request, UserId(principal), db));

        // ---------- Admins (emails listed in Admin:Emails) ----------

        signedIn.MapGet("/admin/hidden", async (ClaimsPrincipal principal, LaunchpadDb db) =>
        {
            var userId = UserId(principal);
            if (!await IsAdmin(db, userId)) return Results.Forbid();
            var posts = await Project(db.Posts.Where(p => p.Hidden).OrderByDescending(p => p.Id).Take(200), db, userId).ToListAsync();
            var replies = await db.Replies.Where(r => r.Hidden).OrderByDescending(r => r.Id).Take(200)
                .Select(r => new { r.Id, r.PostId, r.Kind, r.Body, r.CreatedAt })
                .ToListAsync();
            return Results.Ok(new { posts, replies });
        });

        writes.MapPost("/admin/posts/{id:int}/hidden", async (int id, HiddenRequest request, ClaimsPrincipal principal, LaunchpadDb db) =>
        {
            if (!await IsAdmin(db, UserId(principal))) return Results.Forbid();
            var post = await db.Posts.FindAsync(id);
            if (post is null) return Results.NotFound();
            post.Hidden = request.Hidden;
            post.Reviewed = true;
            await db.SaveChangesAsync();
            return Results.Ok(new { hidden = post.Hidden });
        });

        writes.MapPost("/admin/replies/{id:int}/hidden", async (int id, HiddenRequest request, ClaimsPrincipal principal, LaunchpadDb db) =>
        {
            if (!await IsAdmin(db, UserId(principal))) return Results.Forbid();
            var reply = await db.Replies.FindAsync(id);
            if (reply is null) return Results.NotFound();
            reply.Hidden = request.Hidden;
            reply.Reviewed = true;
            await db.SaveChangesAsync();
            await UpdateReplyCount(db, reply.PostId);
            return Results.Ok(new { hidden = reply.Hidden });
        });
    }

    static async Task<IResult> ReportAsync(string targetType, int targetId, ReportRequest request, int userId, LaunchpadDb db)
    {
        var reason = request.Reason ?? "";
        if (!ReportReasons.Contains(reason)) return Results.BadRequest("Pick a reason.");

        Post? post = null;
        Reply? reply = null;
        if (targetType == "post") post = await db.Posts.FindAsync(targetId);
        else reply = await db.Replies.FindAsync(targetId);
        if (post is null && reply is null) return Results.NotFound();
        if (post?.UserId == userId || reply?.UserId == userId) return Results.BadRequest("You cannot report your own post.");

        var since = DateTime.UtcNow.AddDays(-1);
        if (await db.Reports.CountAsync(r => r.UserId == userId && r.CreatedAt > since) >= DailyReportLimit)
            return Results.BadRequest("You have sent a lot of reports today. Please try again tomorrow.");

        if (!await db.Reports.AnyAsync(r => r.UserId == userId && r.TargetType == targetType && r.TargetId == targetId))
        {
            db.Reports.Add(new Report { UserId = userId, TargetType = targetType, TargetId = targetId, Reason = reason });
            try { await db.SaveChangesAsync(); }
            catch (DbUpdateException) { return Results.NoContent(); } // a double click already reported it
        }

        var reporters = await db.Reports.CountAsync(r => r.TargetType == targetType && r.TargetId == targetId);
        if (reporters >= HideAfterReports)
        {
            if (post is { Reviewed: false }) post.Hidden = true;
            if (reply is { Reviewed: false }) reply.Hidden = true;
            await db.SaveChangesAsync();
            if (reply is not null) await UpdateReplyCount(db, reply.PostId);
        }
        return Results.NoContent();
    }

    static Task UpdateReplyCount(LaunchpadDb db, int postId) =>
        db.Posts.Where(p => p.Id == postId)
            .ExecuteUpdateAsync(s => s.SetProperty(p => p.ReplyCount, p => db.Replies.Count(r => r.PostId == p.Id && !r.Hidden)));

    static IQueryable<PostDto> Project(IQueryable<Post> posts, LaunchpadDb db, int? userId) =>
        posts.Select(p => new PostDto(
            p.Id, p.Board, p.Category, p.Title, p.Body, p.District, p.Area, p.Latitude, p.Longitude,
            p.AuthorName, p.HasPhoto, p.Resolved, p.ResolvedAt, p.Hidden,
            p.MeTooCount, p.ReplyCount, p.FixVoteCount,
            userId != null && db.MeToos.Any(m => m.PostId == p.Id && m.UserId == userId),
            userId != null && db.FixVotes.Any(v => v.PostId == p.Id && v.UserId == userId),
            p.UserId == userId,
            p.CreatedAt));

    static async Task<string> FirstName(LaunchpadDb db, int userId)
    {
        var name = await db.Users.Where(u => u.Id == userId).Select(u => u.Name).SingleAsync();
        var first = name.Trim().Split(' ', StringSplitOptions.RemoveEmptyEntries).FirstOrDefault() ?? "";
        return first.Length > 40 ? first[..40] : first;
    }

    static int UserId(ClaimsPrincipal principal) => int.Parse(principal.FindFirstValue("sub")!);

    // Reading works without signing in; a valid token just adds "mine", "me too" and "it's fixed".
    static int? OptionalUserId(ClaimsPrincipal principal) =>
        int.TryParse(principal.FindFirstValue("sub"), out var id) ? id : null;

    // Lower case, letters and digits only, single spaces: "Pot-hole  near X!" -> "pot hole near x"
    static string Normalize(string text) => NonWord().Replace(text.ToLowerInvariant(), " ").Trim();

    static HashSet<string> Words(string text) =>
        Normalize(text).Split(' ', StringSplitOptions.RemoveEmptyEntries)
            .Where(w => w.Length > 2 && !CommonWords.Contains(w))
            .ToHashSet();

    [GeneratedRegex(@"[^\p{L}\p{N}]+")]
    private static partial Regex NonWord();

    public static double DistanceMeters(double lat1, double lng1, double lat2, double lng2)
    {
        const double EarthRadius = 6_371_000;
        double ToRadians(double degrees) => degrees * Math.PI / 180;
        var dLat = ToRadians(lat2 - lat1);
        var dLng = ToRadians(lng2 - lng1);
        var a = Math.Sin(dLat / 2) * Math.Sin(dLat / 2)
                + Math.Cos(ToRadians(lat1)) * Math.Cos(ToRadians(lat2)) * Math.Sin(dLng / 2) * Math.Sin(dLng / 2);
        return EarthRadius * 2 * Math.Atan2(Math.Sqrt(a), Math.Sqrt(1 - a));
    }

    // The website sends photos as base64 JPEG. Returns null if it is not a usable JPEG within the size limit.
    public static byte[]? DecodePhoto(string base64, int maxBytes)
    {
        var comma = base64.IndexOf(',');
        if (base64.StartsWith("data:") && comma > 0) base64 = base64[(comma + 1)..];
        if (base64.Length > maxBytes / 3 * 4 + 4) return null;

        byte[] bytes;
        try { bytes = Convert.FromBase64String(base64); }
        catch (FormatException) { return null; }
        return bytes.Length > maxBytes ? null : StripJpegMetadata(bytes);
    }

    // Removes EXIF (which can hold the GPS position and phone model), comments, other metadata
    // blocks and anything hidden after the end of the picture, keeping only what is needed to show it.
    // Returns null if the bytes are not a JPEG.
    public static byte[]? StripJpegMetadata(byte[] data)
    {
        if (data.Length < 4 || data[0] != 0xFF || data[1] != 0xD8) return null;

        using var output = new MemoryStream(data.Length);
        output.Write(data, 0, 2);
        var i = 2;
        while (i + 4 <= data.Length)
        {
            if (data[i] != 0xFF) return null;
            var marker = data[i + 1];
            if (marker == 0xFF) { i++; continue; } // padding
            if (marker == 0xDA) // start of the image data: copy up to and including the end marker
            {
                var end = FindEndOfImage(data, i + 2);
                if (end < 0) return null;
                output.Write(data, i, end - i);
                return output.ToArray();
            }
            if (marker is 0xD8 or 0xD9) return null;

            var length = (data[i + 2] << 8) | data[i + 3];
            if (length < 2 || i + 2 + length > data.Length) return null;
            var isMetadata = marker is >= 0xE1 and <= 0xEF or 0xFE; // APP1–APP15 and comments
            if (!isMetadata) output.Write(data, i, 2 + length);
            i += 2 + length;
        }
        return null;
    }

    // Inside image data a real 0xFF byte is always followed by 0x00 or a restart marker,
    // so the first FF D9 is the end of the picture. Returns the index just after it, or -1.
    static int FindEndOfImage(byte[] data, int from)
    {
        for (var i = from; i + 1 < data.Length; i++)
            if (data[i] == 0xFF && data[i + 1] == 0xD9) return i + 2;
        return -1;
    }
}

public record PostDto(
    int Id, string Board, string Category, string Title, string Body, string? District, string? Area,
    double? Latitude, double? Longitude, string? Author, bool HasPhoto, bool Resolved, DateTime? ResolvedAt, bool Hidden,
    int MeTooCount, int ReplyCount, int FixVoteCount, bool MeToo, bool FixVote, bool Mine, DateTime CreatedAt);

public record ReplyDto(int Id, string Kind, string Body, string? Author, bool Hidden, bool Mine, DateTime CreatedAt);

public record NewPostRequest(
    string? Board, string? Category, string? Title, string? Body, string? District, string? Area,
    double? Latitude, double? Longitude, bool ShowName, string? Photo, string? Thumb);
public record NewReplyRequest(string? Kind, string? Body, bool ShowName);
public record ReportRequest(string? Reason);
public record ResolvedRequest(bool Resolved);
public record HiddenRequest(bool Hidden);
