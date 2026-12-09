using Microsoft.EntityFrameworkCore;

namespace Launchpad.Api;

// A person who signed in with Google.
public class User
{
    public int Id { get; set; }
    public required string GoogleId { get; set; }
    public required string Email { get; set; }
    public string Name { get; set; } = "";
    public string? PictureUrl { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

// A link in a user's private section. Only its owner can see it.
public class PrivateLink
{
    public int Id { get; set; }
    public int UserId { get; set; }
    public required string Name { get; set; }
    public required string Url { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

// One search a user made from the Launchpad search box.
public class SearchEntry
{
    public int Id { get; set; }
    public int UserId { get; set; }
    public required string Engine { get; set; }
    public required string Query { get; set; }
    public DateTime SearchedAt { get; set; } = DateTime.UtcNow;
}

// A public post on the Community tab: a civic issue (board "civic") or a help-board post (board "help").
public class Post
{
    public int Id { get; set; }
    public int UserId { get; set; }
    public required string Board { get; set; }
    public required string Category { get; set; }
    public required string Title { get; set; }
    public required string Body { get; set; }
    public string? District { get; set; }
    public string? Area { get; set; }
    public double? Latitude { get; set; }
    public double? Longitude { get; set; }
    public string? AuthorName { get; set; } // first name, only when the poster chose to show it
    public bool HasPhoto { get; set; }
    public int MeTooCount { get; set; } // kept in step with MeToos, so lists and "top" sorting need no counting
    public int ReplyCount { get; set; } // visible replies
    public int FixVoteCount { get; set; } // people (not the author) saying a civic issue is fixed
    public bool Resolved { get; set; } // fixed (civic) or solved (help)
    public DateTime? ResolvedAt { get; set; }
    public bool Hidden { get; set; } // hidden by reports or by an admin
    public bool Reviewed { get; set; } // an admin un-hid it, so reports no longer hide it automatically
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

// The one photo a post may have, kept apart so lists never load the bytes.
public class PostPhoto
{
    public int PostId { get; set; }
    public required byte[] Bytes { get; set; } // up to 1280 px
    public byte[]? Thumb { get; set; } // small copy for lists
}

// A reply under a post: a suggestion, or an offer to help.
public class Reply
{
    public int Id { get; set; }
    public int PostId { get; set; }
    public int UserId { get; set; }
    public required string Kind { get; set; }
    public required string Body { get; set; }
    public string? AuthorName { get; set; }
    public bool Hidden { get; set; }
    public bool Reviewed { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

// "Me too": one per user per post.
public class MeToo
{
    public int PostId { get; set; }
    public int UserId { get; set; }
}

// "It's fixed": someone other than the author confirming a civic issue is fixed. One per user per post.
public class FixVote
{
    public int PostId { get; set; }
    public int UserId { get; set; }
}

// A user flagging a post or reply as spam, abuse, scam and so on. One per user per item.
public class Report
{
    public int Id { get; set; }
    public int UserId { get; set; }
    public required string TargetType { get; set; } // "post" or "reply"
    public int TargetId { get; set; }
    public required string Reason { get; set; }
    public DateTime CreatedAt { get; set; } = DateTime.UtcNow;
}

public class LaunchpadDb(DbContextOptions<LaunchpadDb> options) : DbContext(options)
{
    public DbSet<User> Users => Set<User>();
    public DbSet<PrivateLink> PrivateLinks => Set<PrivateLink>();
    public DbSet<SearchEntry> SearchHistory => Set<SearchEntry>();
    public DbSet<Post> Posts => Set<Post>();
    public DbSet<PostPhoto> PostPhotos => Set<PostPhoto>();
    public DbSet<Reply> Replies => Set<Reply>();
    public DbSet<MeToo> MeToos => Set<MeToo>();
    public DbSet<FixVote> FixVotes => Set<FixVote>();
    public DbSet<Report> Reports => Set<Report>();

    // Runs the model's CREATE statements with IF NOT EXISTS, so new tables and indexes are
    // added and existing ones (and their data) are left alone. New columns on old tables are
    // NOT added: those need a hand-written ALTER TABLE.
    public void CreateMissingTables()
    {
        var script = Database.GenerateCreateScript();
        foreach (var statement in script.Split(';'))
        {
            var sql = statement.Trim();
            if (sql.Length == 0) continue;
            sql = sql.Replace("CREATE TABLE \"", "CREATE TABLE IF NOT EXISTS \"")
                     .Replace("CREATE UNIQUE INDEX \"", "CREATE UNIQUE INDEX IF NOT EXISTS \"")
                     .Replace("CREATE INDEX \"", "CREATE INDEX IF NOT EXISTS \"");
            Database.ExecuteSqlRaw(sql);
        }
    }

    // SQLite forgets that stored times are UTC, so mark them as UTC when read back.
    protected override void ConfigureConventions(ModelConfigurationBuilder conventions)
    {
        conventions.Properties<DateTime>().HaveConversion<UtcDateTimeConverter>();
    }

    protected override void OnModelCreating(ModelBuilder model)
    {
        model.Entity<User>().HasIndex(u => u.GoogleId).IsUnique();
        model.Entity<PrivateLink>().HasIndex(l => l.UserId);
        model.Entity<SearchEntry>().HasIndex(s => new { s.UserId, s.SearchedAt });

        // Deleting a user deletes everything they own.
        model.Entity<PrivateLink>().HasOne<User>().WithMany().HasForeignKey(l => l.UserId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<SearchEntry>().HasOne<User>().WithMany().HasForeignKey(s => s.UserId).OnDelete(DeleteBehavior.Cascade);

        // Community. Deleting a post deletes its photo, replies and me-toos.
        model.Entity<Post>().HasIndex(p => new { p.Board, p.Hidden, p.Id });
        model.Entity<Post>().HasIndex(p => new { p.Board, p.Hidden, p.MeTooCount });
        model.Entity<Post>().HasIndex(p => new { p.Board, p.Category, p.District, p.Resolved });
        model.Entity<Post>().HasIndex(p => new { p.UserId, p.CreatedAt });
        model.Entity<Post>().HasOne<User>().WithMany().HasForeignKey(p => p.UserId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<PostPhoto>().HasKey(p => p.PostId);
        model.Entity<PostPhoto>().HasOne<Post>().WithOne().HasForeignKey<PostPhoto>(p => p.PostId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<Reply>().HasIndex(r => r.PostId);
        model.Entity<Reply>().HasIndex(r => new { r.UserId, r.CreatedAt });
        model.Entity<Reply>().HasOne<Post>().WithMany().HasForeignKey(r => r.PostId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<Reply>().HasOne<User>().WithMany().HasForeignKey(r => r.UserId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<MeToo>().HasKey(m => new { m.PostId, m.UserId });
        model.Entity<MeToo>().HasOne<Post>().WithMany().HasForeignKey(m => m.PostId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<FixVote>().HasKey(v => new { v.PostId, v.UserId });
        model.Entity<FixVote>().HasOne<Post>().WithMany().HasForeignKey(v => v.PostId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<Report>().HasIndex(r => new { r.UserId, r.TargetType, r.TargetId }).IsUnique();
        model.Entity<Report>().HasIndex(r => new { r.TargetType, r.TargetId });
    }
}

public class UtcDateTimeConverter() : Microsoft.EntityFrameworkCore.Storage.ValueConversion.ValueConverter<DateTime, DateTime>(
    value => value.ToUniversalTime(),
    value => DateTime.SpecifyKind(value, DateTimeKind.Utc));
