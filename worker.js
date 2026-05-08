/**
 * Google News Digest — Cloudflare Worker
 *
 * Runs daily at 6:00 AM UTC (8:00 AM CEST).
 * Fetches Google News RSS via rss2json.com (avoids Google blocking CF IPs directly).
 * Builds an HTML digest email and sends it via the Resend API.
 *
 * Required environment secrets (set in Cloudflare dashboard):
 *   RESEND_API_KEY    — your Resend API key
 *   TO_EMAIL          — recipient email address
 *   FROM_EMAIL        — verified sender address in Resend
 *   RSS2JSON_API_KEY  — your rss2json.com API key
 */

// ─── Feed Configuration ───────────────────────────────────────────────────────

const FEEDS = [
  {
    id: "india",
    label: "India",
    flag: "🇮🇳",
    rssUrl: "https://news.google.com/rss?hl=en-IN&gl=IN&ceid=IN:en",
  },
  {
    id: "us",
    label: "United States",
    flag: "🇺🇸",
    rssUrl: "https://news.google.com/rss/headlines/section/geo/US?hl=en-US&gl=US&ceid=US:en",
  },
];

// rss2json.com API base URL
const RSS2JSON_BASE = "https://api.rss2json.com/v1/api.json?rss_url=";

// ─── Entry Point ──────────────────────────────────────────────────────────────

export default {
  // Handles cron trigger
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runDigest(env));
  },

  // Handles HTTP requests — for manual testing
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname === "/trigger") {
      ctx.waitUntil(runDigest(env));
      return new Response("Digest triggered. Check your inbox shortly.", {
        status: 202,
      });
    }

    return new Response("Google News Digest Worker is running.", {
      status: 200,
    });
  },
};

// ─── Main Orchestrator ────────────────────────────────────────────────────────

async function runDigest(env) {
  const dateLabel = formatDate(new Date());
  console.log(`[${dateLabel}] Starting news digest run...`);

  // Fetch all feeds in parallel
  const feedResults = await Promise.all(
    FEEDS.map((feed) => fetchFeed(feed, env))
  );

  // Check if ALL feeds failed
  const allFailed = feedResults.every((r) => r.error !== null);
  if (allFailed) {
    console.error("All feeds failed. Sending failure notice.");
    await sendEmail(env, buildFailureEmail(dateLabel), dateLabel, true);
    return;
  }

  // Build and send the digest
  const html = buildDigestEmail(feedResults, dateLabel);
  await sendEmail(env, html, dateLabel, false);

  console.log(`[${dateLabel}] Digest sent successfully.`);
}

// ─── RSS Fetching via rss2json.com ────────────────────────────────────────────

async function fetchFeed(feed, env) {
  const apiUrl = `${RSS2JSON_BASE}${encodeURIComponent(feed.rssUrl)}&count=100&api_key=${env.RSS2JSON_API_KEY}`;
  console.log(`Fetching: ${feed.label}`);

  try {
    const response = await fetch(apiUrl, {
      signal: AbortSignal.timeout(20000),
    });

    if (!response.ok) {
      throw new Error(`rss2json HTTP ${response.status}`);
    }

    const data = await response.json();

    // rss2json returns { status: "ok", items: [...] } on success
    if (data.status !== "ok") {
      throw new Error(`rss2json error: ${data.message || data.status}`);
    }

    if (!data.items || data.items.length === 0) {
      throw new Error("Feed returned 0 items.");
    }

    const items = data.items.map((item) => ({
      title: item.title,
      link: item.link,
    }));

    console.log(`  ✓ ${feed.label}: ${items.length} headlines`);
    return { feed, items, error: null };

  } catch (err) {
    console.error(`  ✗ ${feed.label} failed: ${err.message}`);
    return { feed, items: [], error: err.message };
  }
}

// ─── Email HTML Builder ───────────────────────────────────────────────────────

function buildDigestEmail(feedResults, dateLabel) {
  // Build section summary line (anchor links not supported in email clients)
  const tocLinks = feedResults
    .map(({ feed, error }) => {
      const status = error ? " ⚠️" : "";
      return `<span style="margin:0 12px; font-weight:600; color:#444;">${feed.flag} ${feed.label}${status}</span>`;
    })
    .join(" &nbsp;|&nbsp; ");

  // Build each regional section
  const sections = feedResults
    .map(({ feed, items, error }) => {
      let content;

      if (error) {
        content = `
          <p style="color:#b00020; font-style:italic; margin:12px 0;">
            ⚠️ Could not load ${feed.label} news at this time (${escapeHtml(error)}).
          </p>`;
      } else {
        const listItems = items
          .map(
            ({ title, link }) =>
              `<li style="margin: 6px 0; line-height:1.5;">
                <a href="${escapeHtml(link)}" style="color:#1a73e8; text-decoration:none;">
                  ${escapeHtml(title)}
                </a>
              </li>`
          )
          .join("\n");

        content = `
          <p style="color:#5f6368; font-size:13px; margin:4px 0 12px 0;">
            ${items.length} headlines
          </p>
          <ul style="padding-left:20px; margin:0;">
            ${listItems}
          </ul>`;
      }

      return `
        <div id="section-${feed.id}" style="margin-bottom:40px;">
          <h2 style="font-size:18px; font-weight:700; color:#202124; border-bottom:2px solid #e8eaed; padding-bottom:8px; margin-bottom:16px;">
            ${feed.flag} ${feed.label}
          </h2>
          ${content}
        </div>`;
    })
    .join("\n");

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>News Digest — ${dateLabel}</title>
</head>
<body style="margin:0; padding:0; background-color:#f8f9fa; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Arial, sans-serif;">

  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#f8f9fa; padding: 24px 0;">
    <tr>
      <td align="center">
        <table width="680" cellpadding="0" cellspacing="0" style="max-width:680px; background:#ffffff; border-radius:8px; overflow:hidden; box-shadow:0 1px 3px rgba(0,0,0,0.1);">

          <!-- Header -->
          <tr>
            <td style="background:#1a73e8; padding:24px 32px;">
              <h1 style="margin:0; color:#ffffff; font-size:22px; font-weight:700; letter-spacing:-0.3px;">
                📰 News Digest
              </h1>
              <p style="margin:6px 0 0 0; color:#d2e3fc; font-size:14px;">
                ${dateLabel}
              </p>
            </td>
          </tr>

          <!-- Section summary -->
          <tr>
            <td style="background:#f1f3f4; padding:14px 32px; text-align:center; font-size:14px; border-bottom:1px solid #e8eaed;">
              ${tocLinks}
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding:32px;">
              ${sections}
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="background:#f1f3f4; padding:16px 32px; text-align:center; border-top:1px solid #e8eaed;">
              <p style="margin:0; font-size:12px; color:#80868b;">
                Delivered by your News Digest Worker · Sources: Google News RSS
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>

</body>
</html>`;
}

function buildFailureEmail(dateLabel) {
  return `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8" /><title>News Digest — Feed Error</title></head>
<body style="font-family: Arial, sans-serif; padding:32px; color:#202124;">
  <h2>📰 News Digest — ${dateLabel}</h2>
  <p style="color:#b00020;">
    ⚠️ All news feeds were unavailable at the time of your scheduled digest.
    This is usually temporary. The next digest will run tomorrow at the usual time.
  </p>
  <p style="color:#5f6368; font-size:13px;">— Your News Digest Worker</p>
</body>
</html>`;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ─── Email Sending via Resend ─────────────────────────────────────────────────

async function sendEmail(env, html, dateLabel, isFailure) {
  const subject = isFailure
    ? `⚠️ News Digest Unavailable — ${dateLabel}`
    : `📰 News Digest — ${dateLabel}`;

  const payload = {
    from: env.FROM_EMAIL,
    to: [env.TO_EMAIL],
    subject,
    html,
  };

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${env.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`Resend API error ${response.status}: ${body}`);
  }

  const result = await response.json();
  console.log(`Email sent. Resend ID: ${result.id}`);
  return result;
}

// ─── Utilities ────────────────────────────────────────────────────────────────

function formatDate(date) {
  return date.toLocaleDateString("en-GB", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}
