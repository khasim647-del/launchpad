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

// ---------- Voice Vent (see VoiceVent.cs) ----------

// One anonymous voice clip. Ids are random, so nobody can walk through them in order.
public class VentClip
{
    public required string Id { get; set; }
    public required string OwnerHash { get; set; } // SHA-256 of the browser's key
    public required string IpHash { get; set; }    // keyed hash of the network, for limits and reports
    public int Seconds { get; set; }
    public required string Voice { get; set; }
    public required string ContentType { get; set; }
    public DateTime CreatedAt { get; set; }
    public DateTime ExpiresAt { get; set; }
    public bool Hidden { get; set; }
    public int Hugs { get; set; }
    public int Sames { get; set; }
    public int Strongs { get; set; }
    public int ReplyCount { get; set; }
}

// The audio, kept apart so lists never load it.
public class VentClipAudio
{
    public required string ClipId { get; set; }
    public required byte[] Bytes { get; set; }
}

// A voice reply to a clip. Only the clip's owner and the reply's author can hear it.
public class VentReply
{
    public required string Id { get; set; }
    public required string ClipId { get; set; }
    public required string AuthorHash { get; set; }
    public required string IpHash { get; set; }
    public int Seconds { get; set; }
    public required string Voice { get; set; }
    public required string ContentType { get; set; }
    public DateTime CreatedAt { get; set; }
    public bool Hidden { get; set; }
}

public class VentReplyAudio
{
    public required string ReplyId { get; set; }
    public required byte[] Bytes { get; set; }
}

// One reaction per browser per clip.
public class VentReaction
{
    public required string ClipId { get; set; }
    public required string OwnerHash { get; set; }
    public required string Kind { get; set; }
}

public class VentReport
{
    public int Id { get; set; }
    public required string TargetType { get; set; } // "clip" or "reply"
    public required string TargetId { get; set; }
    public required string ReporterHash { get; set; }
    public required string IpHash { get; set; }
    public required string Reason { get; set; }
    public DateTime CreatedAt { get; set; }
}

public class LaunchpadDb(DbContextOptions<LaunchpadDb> options) : DbContext(options)
{
    public DbSet<User> Users => Set<User>();
    public DbSet<PrivateLink> PrivateLinks => Set<PrivateLink>();
    public DbSet<SearchEntry> SearchHistory => Set<SearchEntry>();
    public DbSet<VentClip> VentClips => Set<VentClip>();
    public DbSet<VentClipAudio> VentClipAudio => Set<VentClipAudio>();
    public DbSet<VentReply> VentReplies => Set<VentReply>();
    public DbSet<VentReplyAudio> VentReplyAudio => Set<VentReplyAudio>();
    public DbSet<VentReaction> VentReactions => Set<VentReaction>();
    public DbSet<VentReport> VentReports => Set<VentReport>();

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

        // Voice Vent. Deleting a clip deletes its audio, replies, reply audio and reactions.
        model.Entity<VentClip>().HasIndex(c => new { c.Hidden, c.ExpiresAt });
        model.Entity<VentClip>().HasIndex(c => new { c.OwnerHash, c.CreatedAt });
        model.Entity<VentClip>().HasIndex(c => new { c.IpHash, c.CreatedAt });
        model.Entity<VentClipAudio>().HasKey(a => a.ClipId);
        model.Entity<VentClipAudio>().HasOne<VentClip>().WithOne().HasForeignKey<VentClipAudio>(a => a.ClipId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<VentReply>().HasIndex(r => new { r.ClipId, r.CreatedAt });
        model.Entity<VentReply>().HasIndex(r => new { r.AuthorHash, r.CreatedAt });
        model.Entity<VentReply>().HasIndex(r => new { r.IpHash, r.CreatedAt });
        model.Entity<VentReply>().HasOne<VentClip>().WithMany().HasForeignKey(r => r.ClipId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<VentReplyAudio>().HasKey(a => a.ReplyId);
        model.Entity<VentReplyAudio>().HasOne<VentReply>().WithOne().HasForeignKey<VentReplyAudio>(a => a.ReplyId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<VentReaction>().HasKey(r => new { r.ClipId, r.OwnerHash });
        model.Entity<VentReaction>().HasOne<VentClip>().WithMany().HasForeignKey(r => r.ClipId).OnDelete(DeleteBehavior.Cascade);
        model.Entity<VentReport>().HasIndex(r => new { r.TargetType, r.TargetId, r.ReporterHash }).IsUnique();
        model.Entity<VentReport>().HasIndex(r => new { r.IpHash, r.CreatedAt });
        model.Entity<VentReport>().HasIndex(r => r.CreatedAt);

    }
}

public class UtcDateTimeConverter() : Microsoft.EntityFrameworkCore.Storage.ValueConversion.ValueConverter<DateTime, DateTime>(
    value => value.ToUniversalTime(),
    value => DateTime.SpecifyKind(value, DateTimeKind.Utc));
