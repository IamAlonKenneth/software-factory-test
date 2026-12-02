import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import dotenv from 'dotenv';
import { sanitizePreviewHtml } from '../api/src/preview.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
for (const candidate of [path.join(root, '.env'), path.join(root, '.env.example')]) {
  dotenv.config({ path: candidate });
}

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error('DATABASE_URL is not set. Copy .env.example to .env first.');
  process.exit(1);
}

interface SeedVariable {
  name: string;
  required: boolean;
  example?: string | number | boolean;
}

interface SeedVersion {
  subject: string;
  preheader: string;
  headline: string;
  intro: string;
  body: string;
  ctaLabel: string;
  variables?: SeedVariable[];
}

interface SeedTemplate {
  slug: string;
  name: string;
  description: string;
  category: string;
  tags: string[];
  sourceAgent: string;
  status: 'draft' | 'active' | 'archived';
  versions: SeedVersion[];
}

const BASE_VARIABLES: SeedVariable[] = [
  { name: 'firstName', required: true, example: 'Ada' },
  { name: 'product', required: false, example: 'Acme' },
  { name: 'ctaUrl', required: true, example: 'https://example.com/start' },
];

function emailHtml(version: SeedVersion, footer: string): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${version.headline}</title>
</head>
<body style="margin:0;padding:0;background-color:#f4f4f7;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f4f4f7;padding:24px 0;">
    <tr>
      <td align="center">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" border="0" style="width:600px;max-width:600px;background-color:#ffffff;border-radius:8px;font-family:Arial,Helvetica,sans-serif;color:#1f2933;">
          <tr>
            <td style="padding:32px 40px 8px 40px;">
              <p style="margin:0 0 8px 0;font-size:12px;letter-spacing:1px;text-transform:uppercase;color:#8a94a6;">{{product}}</p>
              <h1 style="margin:0;font-size:26px;line-height:34px;color:#102a43;">${version.headline}</h1>
            </td>
          </tr>
          <tr>
            <td style="padding:8px 40px 0 40px;font-size:16px;line-height:26px;">
              <p style="margin:0 0 16px 0;">Hi {{firstName}},</p>
              <p style="margin:0 0 16px 0;">${version.intro}</p>
              <p style="margin:0 0 24px 0;">${version.body}</p>
            </td>
          </tr>
          <tr>
            <td align="left" style="padding:0 40px 32px 40px;">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td bgcolor="#2563eb" style="border-radius:6px;">
                    <a href="{{ctaUrl}}" style="display:inline-block;padding:12px 22px;font-size:15px;font-weight:bold;color:#ffffff;text-decoration:none;">${version.ctaLabel}</a>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:20px 40px 32px 40px;border-top:1px solid #e4e7eb;font-size:12px;line-height:18px;color:#8a94a6;">
              ${footer}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function v(
  subject: string,
  headline: string,
  intro: string,
  body: string,
  ctaLabel: string,
): SeedVersion {
  return {
    subject,
    preheader: `${headline} — quick note from {{product}}`,
    headline,
    intro,
    body,
    ctaLabel,
    variables: BASE_VARIABLES,
  };
}

const TEMPLATES: SeedTemplate[] = [
  {
    slug: 'welcome-email',
    name: 'Welcome Email',
    description: 'Sent immediately after signup to set expectations.',
    category: 'welcome',
    tags: ['onboarding', 'signup', 'welcome'],
    sourceAgent: 'copy-agent',
    status: 'active',
    versions: [
      v(
        'Welcome to {{product}}!',
        'Welcome aboard, {{firstName}}',
        'Your account is ready and we are glad you are here.',
        'Start with a quick tour, then invite your team whenever you are ready.',
        'Take the tour',
      ),
      v(
        'Welcome to {{product}}, {{firstName}}',
        'You are in, {{firstName}}',
        'Your workspace is live. Here is the fastest way to get value today.',
        'Create your first project and we will walk you through the rest.',
        'Create your first project',
      ),
      v(
        'Welcome to {{product}}!',
        'Welcome aboard, {{firstName}}',
        'Your account is ready. Three shortcuts will get you to a first win in under ten minutes.',
        'Set up your workspace, invite a teammate, and publish your first item.',
        'Get started',
      ),
    ],
  },
  {
    slug: 'onboarding-day-1',
    name: 'Day 1: Getting Started',
    description: 'First onboarding step, sent one day after signup.',
    category: 'onboarding',
    tags: ['onboarding', 'trial'],
    sourceAgent: 'lifecycle-agent',
    status: 'active',
    versions: [
      v(
        'Your first step in {{product}}',
        'One small step, {{firstName}}',
        'Yesterday you signed up. Today, let us make the workspace yours.',
        'Connect your data source and we will prefill your first dashboard.',
        'Connect a source',
      ),
    ],
  },
  {
    slug: 'onboarding-day-3',
    name: 'Day 3: First Win',
    description: 'Nudge toward the first meaningful outcome in the trial.',
    category: 'onboarding',
    tags: ['onboarding', 'trial', 'activation'],
    sourceAgent: 'lifecycle-agent',
    status: 'draft',
    versions: [
      v(
        'Ready for your first win, {{firstName}}?',
        'Let us get you a win',
        'Trials that complete this one action are five times more likely to stick.',
        'Publish a template and share the preview with a teammate.',
        'Publish a template',
      ),
    ],
  },
  {
    slug: 'receipt-order-confirmation',
    name: 'Order Confirmation',
    description: 'Transactional receipt sent when an order is placed.',
    category: 'receipt',
    tags: ['transactional', 'billing'],
    sourceAgent: 'design-agent',
    status: 'active',
    versions: [
      v(
        'Your {{product}} order is confirmed',
        'Order confirmed',
        'Thanks for your order, {{firstName}}. We are getting it ready now.',
        'You will receive a shipping update as soon as your parcel leaves the warehouse.',
        'View your order',
      ),
    ],
  },
  {
    slug: 'receipt-refund',
    name: 'Refund Processed',
    description: 'Sent after a refund is issued to the original payment method.',
    category: 'receipt',
    tags: ['transactional', 'billing', 'refund'],
    sourceAgent: 'design-agent',
    status: 'active',
    versions: [
      v(
        'Your {{product}} refund is on its way',
        'Refund processed',
        'We have issued your refund, {{firstName}}. Banks usually post it within five business days.',
        'No action is needed from you. Reply to this email if anything looks off.',
        'View refund details',
      ),
    ],
  },
  {
    slug: 'winback-30-day',
    name: 'We Miss You (30 days)',
    description: 'Winback email for users inactive for 30 days.',
    category: 'winback',
    tags: ['winback', 'reactivation'],
    sourceAgent: 'copy-agent',
    status: 'active',
    versions: [
      v(
        'Still thinking about {{product}}, {{firstName}}?',
        'Your workspace is still here',
        'A lot has changed since your last visit, and your data is right where you left it.',
        'Pick up where you stopped, or start fresh with one of our new templates.',
        'Return to {{product}}',
      ),
    ],
  },
  {
    slug: 'winback-last-chance',
    name: 'Last Chance Offer',
    description: 'Final winback touch with a time-boxed incentive.',
    category: 'winback',
    tags: ['winback', 'offer'],
    sourceAgent: 'copy-agent',
    status: 'draft',
    versions: [
      v(
        'One last thing before we close your {{product}} trial',
        'Your trial ends soon',
        'We are holding your workspace for a few more days, {{firstName}}.',
        'Upgrade today and keep every template, version, and teammate exactly as they are.',
        'Keep my workspace',
      ),
    ],
  },
  {
    slug: 'cart-abandonment-1h',
    name: 'Still Thinking About It?',
    description: 'Cart abandonment email sent one hour after checkout starts.',
    category: 'cart',
    tags: ['commerce', 'abandonment'],
    sourceAgent: 'copy-agent',
    status: 'active',
    versions: [
      v(
        'You left something behind, {{firstName}}',
        'Still thinking it over?',
        'Your cart is saved, but stock moves quickly.',
        'Finish checkout now and we will keep your place in line.',
        'Complete my order',
      ),
    ],
  },
  {
    slug: 'cart-abandonment-24h',
    name: 'Your Cart Is Waiting',
    description: 'Second cart abandonment touch, archived in favour of the 1h flow.',
    category: 'cart',
    tags: ['commerce', 'abandonment'],
    sourceAgent: 'lifecycle-agent',
    status: 'archived',
    versions: [
      v(
        'Your {{product}} cart is about to expire',
        'Your cart is waiting',
        'We saved your picks for one more day, {{firstName}}.',
        'After that we will release the items back to the store.',
        'Resume checkout',
      ),
    ],
  },
  {
    slug: 'product-update-feature',
    name: 'New Feature Announcement',
    description: 'Announces a shipped feature to active users.',
    category: 'product-update',
    tags: ['product', 'announcement'],
    sourceAgent: 'design-agent',
    status: 'active',
    versions: [
      v(
        'New in {{product}}: version history',
        'Every version, one click away',
        'You can now compare any two versions of a template, {{firstName}}.',
        'Open a template and use the history tab to preview, diff, or restore.',
        'See what is new',
      ),
    ],
  },
  {
    slug: 'product-update-maintenance',
    name: 'Scheduled Maintenance',
    description: 'Advance notice of a planned maintenance window.',
    category: 'product-update',
    tags: ['product', 'operations'],
    sourceAgent: 'design-agent',
    status: 'active',
    versions: [
      v(
        'Planned maintenance for {{product}}',
        'A short maintenance window',
        'We are upgrading the service, {{firstName}}. Most features stay online.',
        'The gallery will be read-only for about fifteen minutes while we migrate data.',
        'Check the status page',
      ),
    ],
  },
  {
    slug: 'password-reset',
    name: 'Reset Your Password',
    description: 'Transactional password reset link, sent on request only.',
    category: 'transactional',
    tags: ['transactional', 'security'],
    sourceAgent: 'copy-agent',
    status: 'active',
    versions: [
      v(
        'Reset your {{product}} password',
        'Reset your password',
        'We received a request to reset the password for your account, {{firstName}}.',
        'This link expires in 30 minutes. If you did not ask for it, you can ignore this email.',
        'Choose a new password',
      ),
    ],
  },
];

function contentHash(html: string, subject: string): string {
  return createHash('sha256').update(`${html}\n${subject}`, 'utf8').digest('hex');
}

function seedIdempotencyKey(index: number, version: number): string {
  return `00000000-0000-4000-8000-${(index * 10 + version).toString(16).padStart(12, '0')}`;
}

const client = new pg.Client({ connectionString });
await client.connect();

let templatesSeeded = 0;
let versionsSeeded = 0;
let versionsSkipped = 0;

try {
  await client.query('BEGIN');

  for (const [index, template] of TEMPLATES.entries()) {
    const createdAt = new Date(Date.now() - (30 - index) * 24 * 60 * 60 * 1000);
    const lastVersion = template.versions[template.versions.length - 1];
    if (!lastVersion) continue;

    const existing = await client.query<{ id: string }>(
      'SELECT id FROM email_template WHERE slug = $1',
      [template.slug],
    );
    let templateId = existing.rows[0]?.id;

    if (!templateId) {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO email_template
           (slug, name, description, category, tags, status, source_agent,
            search_tsv, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5::text[], $6::template_status, $7,
                 setweight(to_tsvector('english', $2), 'A')
              || setweight(to_tsvector('english', $3), 'B')
              || setweight(to_tsvector('english', $8), 'C'),
                 $9, $9)
         RETURNING id`,
        [
          template.slug,
          template.name,
          template.description,
          template.category,
          template.tags,
          template.status,
          template.sourceAgent,
          lastVersion.subject,
          createdAt,
        ],
      );
      templateId = inserted.rows[0]?.id;
      if (!templateId) throw new Error(`Failed to insert template ${template.slug}`);
      templatesSeeded += 1;
    }

    let currentVersionId: string | null = null;
    let currentSubject = lastVersion.subject;

    for (const [versionIndex, version] of template.versions.entries()) {
      const versionNumber = versionIndex + 1;
      const html = emailHtml(version, `You are receiving this because you use {{product}}. Unsubscribe anytime.`);
      const preview = sanitizePreviewHtml(html);
      const hash = contentHash(html, version.subject);
      const versionCreatedAt = new Date(
        createdAt.getTime() + versionNumber * 2 * 24 * 60 * 60 * 1000,
      );

      const found = await client.query<{ id: string }>(
        'SELECT id FROM template_version WHERE template_id = $1 AND content_hash = $2',
        [templateId, hash],
      );
      let versionId = found.rows[0]?.id;

      if (!versionId) {
        const insertedVersion = await client.query<{ id: string }>(
          `INSERT INTO template_version
             (template_id, version, subject, preheader, html, preview_html, plain_text,
              variables, content_hash, created_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10)
           RETURNING id`,
          [
            templateId,
            versionNumber,
            version.subject,
            version.preheader,
            html,
            preview,
            `${version.headline}\n\nHi {{firstName}},\n\n${version.intro}\n\n${version.body}\n\n${version.ctaLabel}: {{ctaUrl}}`,
            JSON.stringify(version.variables ?? []),
            hash,
            versionCreatedAt,
          ],
        );
        versionId = insertedVersion.rows[0]?.id;
        if (!versionId) throw new Error(`Failed to insert version ${template.slug} v${versionNumber}`);
        versionsSeeded += 1;

        await client.query(
          `INSERT INTO thumbnail_job (version_id, status, created_at)
           VALUES ($1, 'pending', $2)`,
          [versionId, versionCreatedAt],
        );
        await client.query(
          `INSERT INTO ingest_event
             (template_id, version_id, source_agent, idempotency_key, received_at,
              payload_bytes, outcome)
           VALUES ($1, $2, $3, $4, $5, $6, 'created_version')
           ON CONFLICT (source_agent, idempotency_key) DO NOTHING`,
          [
            templateId,
            versionId,
            template.sourceAgent,
            seedIdempotencyKey(index, versionNumber),
            versionCreatedAt,
            Buffer.byteLength(JSON.stringify({ slug: template.slug, version: versionNumber })),
          ],
        );
      } else {
        versionsSkipped += 1;
      }

      currentVersionId = versionId;
      currentSubject = version.subject;
    }

    const updatedAt = new Date(createdAt.getTime() + template.versions.length * 2 * 24 * 60 * 60 * 1000);
    await client.query(
      `UPDATE email_template
          SET current_version_id = $2,
              updated_at = $3,
              search_tsv = setweight(to_tsvector('english', name), 'A')
                        || setweight(to_tsvector('english', description), 'B')
                        || setweight(to_tsvector('english', $4), 'C')
        WHERE id = $1`,
      [templateId, currentVersionId, updatedAt, currentSubject],
    );
  }

  // Exactly one API key for copy-agent; the raw value is printed once, on creation.
  const existingKey = await client.query<{ key_prefix: string }>(
    `SELECT key_prefix FROM api_key
      WHERE source_agent = 'copy-agent' AND status = 'active'
      ORDER BY created_at ASC LIMIT 1`,
  );
  let printedKey: string | null = null;
  if (existingKey.rows.length === 0) {
    const { randomBytes } = await import('node:crypto');
    const raw = `tg_${randomBytes(32).toString('base64url')}`;
    const prefix = raw.slice(3, 11);
    const hash = createHash('sha256').update(raw, 'utf8').digest('hex');
    await client.query(
      `INSERT INTO api_key (source_agent, key_prefix, key_hash)
       VALUES ('copy-agent', $1, $2)`,
      [prefix, hash],
    );
    printedKey = raw;
  }

  await client.query('COMMIT');

  if (printedKey) {
    console.log('');
    console.log('============================================================');
    console.log(' copy-agent API key (shown once, store it now):');
    console.log(`   ${printedKey}`);
    console.log('============================================================');
    console.log('');
  } else {
    console.log(
      `copy-agent API key already present (prefix tg_${existingKey.rows[0]?.key_prefix}); not reprinting.`,
    );
  }

  const totals = await client.query<{ templates: number; versions: number; events: number }>(
    `SELECT (SELECT COUNT(*)::int FROM email_template)  AS templates,
            (SELECT COUNT(*)::int FROM template_version) AS versions,
            (SELECT COUNT(*)::int FROM ingest_event)     AS events`,
  );
  const total = totals.rows[0];
  console.log(
    `Seed complete: +${templatesSeeded} templates, +${versionsSeeded} versions ` +
      `(${versionsSkipped} already present). Totals: ${total?.templates} templates, ` +
      `${total?.versions} versions, ${total?.events} ingest events.`,
  );
} catch (error) {
  await client.query('ROLLBACK');
  console.error('Seed failed:', error);
  process.exitCode = 1;
} finally {
  await client.end();
}
