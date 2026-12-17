using System.Threading.RateLimiting;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.AspNetCore.RateLimiting;

namespace Launchpad.Api;

// Rate limits, trusted proxy settings and response headers for the whole API.
public static class Security
{
    // ---------- Rate limits (per IP address, per minute) ----------

    public static void AddLaunchpadRateLimits(this IServiceCollection services, IConfiguration config)
    {
        var section = config.GetSection("RateLimits");
        int Limit(string name, int fallback) => section.GetValue(name, fallback);

        services.AddRateLimiter(options =>
        {
            options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
            options.OnRejected = (context, _) =>
            {
                context.HttpContext.Response.Headers.RetryAfter = "60";
                return ValueTask.CompletedTask;
            };

            // Every request counts towards this one.
            options.GlobalLimiter = PartitionedRateLimiter.Create<HttpContext, string>(http =>
                RateLimitPartition.GetFixedWindowLimiter(ClientIp(http), _ => PerMinute(Limit("PerMinute", 300))));

            // Stricter ones for particular endpoints.
            Policy(options, RateLimits.SignIn, Limit("SignInsPerMinute", 10));
            Policy(options, RateLimits.Upload, Limit("UploadsPerMinute", 6));
            Policy(options, RateLimits.Action, Limit("ActionsPerMinute", 60));
            Policy(options, RateLimits.Read, Limit("ReadsPerMinute", 150));
        });
    }

    static void Policy(RateLimiterOptions options, string name, int permits) =>
        options.AddPolicy(name, http => RateLimitPartition.GetFixedWindowLimiter(ClientIp(http), _ => PerMinute(permits)));

    static FixedWindowRateLimiterOptions PerMinute(int permits) =>
        new() { PermitLimit = permits, Window = TimeSpan.FromMinutes(1), QueueLimit = 0 };

    static string ClientIp(HttpContext http) => http.Connection.RemoteIpAddress?.ToString() ?? "unknown";

    // ---------- Behind Azure's front end ----------

    // Azure App Service puts the visitor's real address in X-Forwarded-For. Only the last entry,
    // the one Azure itself added, is trusted, so a visitor can't pretend to be someone else.
    // Turn this off (ForwardedHeaders:Enabled = false) if the API is ever reachable without a proxy.
    public static void AddTrustedProxy(this IServiceCollection services) =>
        services.Configure<ForwardedHeadersOptions>(options =>
        {
            options.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto;
            options.ForwardLimit = 1;
            options.KnownNetworks.Clear();
            options.KnownProxies.Clear();
        });

    // ---------- Response headers ----------

    // The API only ever returns JSON and audio, so nothing it sends may run as a page.
    public static void UseSecurityHeaders(this WebApplication app) =>
        app.Use(async (context, next) =>
        {
            context.Response.OnStarting(() =>
            {
                var headers = context.Response.Headers;
                headers.XContentTypeOptions = "nosniff";
                headers.XFrameOptions = "DENY";
                headers.ContentSecurityPolicy = "default-src 'none'; frame-ancestors 'none'; sandbox";
                headers["Referrer-Policy"] = "no-referrer";
                headers["Cross-Origin-Resource-Policy"] = "same-origin"; // other sites can't embed our audio
                if (!headers.ContainsKey("Cache-Control")) headers.CacheControl = "no-store";
                return Task.CompletedTask;
            });
            await next();
        });
}

public static class RateLimits
{
    public const string SignIn = "sign-in";
    public const string Upload = "vent-upload";
    public const string Action = "vent-action";
    public const string Read = "vent-read";
}
