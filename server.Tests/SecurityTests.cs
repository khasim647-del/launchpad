using System.Net;
using System.Net.Http.Headers;
using System.Net.Http.Json;
using System.Security.Claims;
using System.Text;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace Launchpad.Api.Tests;

// Checks that apply to the whole API, not one feature.
public class SecurityTests : IDisposable
{
    private readonly ApiFactory _api = new();

    public void Dispose() => _api.Dispose();

    [Theory]
    [InlineData("/")]
    [InlineData("/api/me")]
    [InlineData("/api/vent/orbit")]
    public async Task Every_response_carries_the_security_headers(string path)
    {
        var response = await _api.CreateClient().GetAsync(path);

        Assert.Equal("nosniff", response.Headers.GetValues("X-Content-Type-Options").Single());
        Assert.Equal("DENY", response.Headers.GetValues("X-Frame-Options").Single());
        Assert.Equal("no-referrer", response.Headers.GetValues("Referrer-Policy").Single());
        Assert.Equal("default-src 'none'; frame-ancestors 'none'; sandbox", response.Headers.GetValues("Content-Security-Policy").Single());
        Assert.False(response.Headers.Contains("Server"));
    }

    [Fact]
    public async Task Private_data_is_never_cached()
    {
        var client = await _api.SignedInClientAsync("cache-user");

        var response = await client.GetAsync("/api/private-links");

        Assert.True(response.Headers.CacheControl!.NoStore);
    }

    [Fact]
    public async Task Only_our_website_may_call_the_api_from_a_browser()
    {
        var client = _api.CreateClient();

        var ours = await client.SendAsync(Preflight("http://localhost:5173", "X-Vent-Key"));
        var other = await client.SendAsync(Preflight("https://evil.example", "X-Vent-Key"));

        Assert.Equal("http://localhost:5173", ours.Headers.GetValues("Access-Control-Allow-Origin").Single());
        Assert.Contains("X-Vent-Key", ours.Headers.GetValues("Access-Control-Allow-Headers").Single(), StringComparison.OrdinalIgnoreCase);
        Assert.False(other.Headers.Contains("Access-Control-Allow-Origin"));
    }

    [Fact]
    public async Task Cross_site_requests_cannot_use_methods_or_headers_we_do_not_need()
    {
        var response = await _api.CreateClient().SendAsync(Preflight("http://localhost:5173", "X-Evil", "PATCH"));

        Assert.False(response.Headers.Contains("Access-Control-Allow-Methods")
            && response.Headers.GetValues("Access-Control-Allow-Methods").Single().Contains("PATCH"));
        Assert.False(response.Headers.Contains("Access-Control-Allow-Headers")
            && response.Headers.GetValues("Access-Control-Allow-Headers").Single().Contains("X-Evil", StringComparison.OrdinalIgnoreCase));
    }

    static HttpRequestMessage Preflight(string origin, string header, string method = "POST")
    {
        var request = new HttpRequestMessage(HttpMethod.Options, "/api/vent/clips");
        request.Headers.Add("Origin", origin);
        request.Headers.Add("Access-Control-Request-Method", method);
        request.Headers.Add("Access-Control-Request-Headers", header);
        return request;
    }

    [Fact]
    public async Task Tokens_signed_with_another_key_are_refused()
    {
        var forged = new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
        {
            Issuer = "launchpad-api",
            Audience = "launchpad-api",
            Subject = new ClaimsIdentity([new Claim("sub", "1")]),
            Expires = DateTime.UtcNow.AddDays(1),
            SigningCredentials = new SigningCredentials(
                new SymmetricSecurityKey(Encoding.UTF8.GetBytes("some-other-key-that-is-long-enough-1234567890")), SecurityAlgorithms.HmacSha256),
        });

        Assert.Equal(HttpStatusCode.Unauthorized, (await WithToken(forged).GetAsync("/api/me")).StatusCode);
    }

    [Fact]
    public async Task Unsigned_tokens_are_refused()
    {
        static string B64(string s) => Base64UrlEncoder.Encode(s);
        var unsigned = $"{B64("{\"alg\":\"none\",\"typ\":\"JWT\"}")}.{B64("{\"sub\":\"1\",\"iss\":\"launchpad-api\",\"aud\":\"launchpad-api\",\"exp\":4102444800}")}.";

        Assert.Equal(HttpStatusCode.Unauthorized, (await WithToken(unsigned).GetAsync("/api/me")).StatusCode);
    }

    [Fact]
    public async Task Expired_tokens_are_refused()
    {
        var expired = new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
        {
            Issuer = "launchpad-api",
            Audience = "launchpad-api",
            Subject = new ClaimsIdentity([new Claim("sub", "1")]),
            NotBefore = DateTime.UtcNow.AddDays(-9),
            IssuedAt = DateTime.UtcNow.AddDays(-9),
            Expires = DateTime.UtcNow.AddDays(-2),
            SigningCredentials = new SigningCredentials(
                new SymmetricSecurityKey(Encoding.UTF8.GetBytes(ApiFactory.TestJwtKey)), SecurityAlgorithms.HmacSha256),
        });

        Assert.Equal(HttpStatusCode.Unauthorized, (await WithToken(expired).GetAsync("/api/me")).StatusCode);
    }

    HttpClient WithToken(string token)
    {
        var client = _api.CreateClient();
        client.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Bearer", token);
        return client;
    }

    [Fact]
    public async Task Sign_in_attempts_are_rate_limited()
    {
        _api.Settings["RateLimits:SignInsPerMinute"] = "3";
        var client = _api.CreateClient();

        for (var i = 0; i < 3; i++) await client.PostAsJsonAsync("/api/auth/google", new { credential = "wrong" });
        var fourth = await client.PostAsJsonAsync("/api/auth/google", new { credential = "wrong" });

        Assert.Equal(HttpStatusCode.TooManyRequests, fourth.StatusCode);
    }

    [Fact]
    public async Task Every_endpoint_shares_an_overall_rate_limit()
    {
        _api.Settings["RateLimits:PerMinute"] = "5";
        var client = _api.CreateClient();

        for (var i = 0; i < 5; i++) await client.GetAsync("/");

        Assert.Equal(HttpStatusCode.TooManyRequests, (await client.GetAsync("/")).StatusCode);
    }

    [Fact]
    public async Task Bodies_over_3_mb_are_refused_before_they_are_read()
    {
        var client = await _api.SignedInClientAsync("big-body");
        var huge = new StringContent("{\"name\":\"" + new string('a', 3_100_000) + "\"}", Encoding.UTF8, "application/json");

        var response = await client.PostAsync("/api/private-links", huge);

        Assert.True(response.StatusCode is HttpStatusCode.RequestEntityTooLarge or HttpStatusCode.BadRequest);
    }

    [Theory]
    [InlineData("javascript:alert(1)")]
    [InlineData("data:text/html,<script>alert(1)</script>")]
    [InlineData("file:///etc/passwd")]
    [InlineData("vbscript:msgbox(1)")]
    public async Task Private_links_only_accept_web_addresses(string url)
    {
        var client = await _api.SignedInClientAsync("xss-user");

        var response = await client.PostAsJsonAsync("/api/private-links", new { name = "x", url });

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
    }
}
