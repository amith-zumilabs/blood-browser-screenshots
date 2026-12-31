// Metadata files ("sidecars"): when a picture was taken, of which address, and what the page says about itself. File
// browsers that know this layout, such as ZumiFiles, pair ".photo.png.json" with "photo.png".
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const thumbnailPath = (picture) => path.join(path.dirname(picture), `.${path.basename(picture)}.thumbnail.jpg`);
export const sidecarPath = (picture) => path.join(path.dirname(picture), `.${path.basename(picture)}.json`);

// Runs in the page.
export function readPageDetails() {
  const content = (selector) => document.querySelector(selector)?.getAttribute('content')?.trim() ?? '';
  const keywords = content('meta[name="keywords"]') || content('meta[property="keywords"]') || content('meta[name="news_keywords"]');
  const articleTags = [...document.querySelectorAll('meta[property="article:tag"]')].map((el) => el.getAttribute('content') ?? '');
  return {
    url: location.href,
    title: document.title,
    tags: [...new Set([...keywords.split(','), ...articleTags].map((tag) => tag.trim()).filter(Boolean))],
    meta: {
      description: content('meta[name="description"]') || content('meta[property="og:description"]'),
      keywords,
      ogTitle: content('meta[property="og:title"]'),
      ogDescription: content('meta[property="og:description"]'),
      ogImage: content('meta[property="og:image"]'),
      ogType: content('meta[property="og:type"]'),
      author: content('meta[name="author"]'),
      canonicalUrl: document.querySelector('link[rel="canonical"]')?.href ?? '',
    },
  };
}

// listedUrl is the address in the sitemap or list. It is only recorded if the picture is of another one.
export function buildSidecar({ picture, takenAt, details, listedUrl, mode, viewport, scale }) {
  const { hostname, pathname, hash } = new URL(details.url);
  const pad = (n) => String(n).padStart(2, '0');
  const [year, month, day] = [String(takenAt.getFullYear()), pad(takenAt.getMonth() + 1), pad(takenAt.getDate())];
  const [hour, minute, second] = [takenAt.getHours(), takenAt.getMinutes(), takenAt.getSeconds()].map(pad);
  return {
    capturedAt: takenAt.toISOString(),
    imageFile: path.basename(picture),
    description: '',
    tags: details.tags,
    context: {
      url: details.url,
      ...(listedUrl !== details.url && { listedUrl }),
      title: details.title,
      domain: hostname,
      path: pathname,
      pathParts: pathname.split('/').filter(Boolean),
      hash: hash.replace(/^#/, ''),
      timestamp: `${year}${month}${day}_${hour}${minute}${second}`, // Local time, like the parts below
      year, month, day, hour, minute, second,
      captureType: mode === 'full' ? 'full' : 'visible',
      resolution: `${viewport.width}x${viewport.height}`,
      viewportWidth: viewport.width,
      viewportHeight: viewport.height,
      ...(scale !== 1 && { deviceScaleFactor: scale }),
    },
    meta: details.meta,
  };
}

// Retaking a picture must not lose the description, tags, colour or other details added later.
export async function saveSidecar(picture, fresh) {
  const file = sidecarPath(picture);
  let old = {};
  try {
    const parsed = JSON.parse(await readFile(file, 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) old = parsed;
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  const tags = [...new Set([...(Array.isArray(old.tags) ? old.tags : []), ...fresh.tags])];
  await writeFile(file, JSON.stringify({ ...old, ...fresh, description: old.description || '', tags }, null, 2));
}

// The top of the page in the shape of the screen, as a JPEG of at most 320 pixels. A
// whole long page made that small would be a strip a few pixels wide.
export async function saveThumbnail(page, picture, { width, height }, scale) {
  const session = await page.context().newCDPSession(page);
  try {
    const { x, y } = await page.evaluate(() => ({ x: scrollX, y: scrollY }));
    const { data } = await session.send('Page.captureScreenshot', {
      format: 'jpeg',
      quality: 80,
      clip: { x, y, width, height, scale: Math.min(1, 320 / (Math.max(width, height) * scale)) },
    });
    await writeFile(thumbnailPath(picture), Buffer.from(data, 'base64'));
  } finally {
    await session.detach().catch(() => {});
  }
}
