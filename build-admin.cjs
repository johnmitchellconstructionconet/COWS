// The whole dashboard shares the website's source, but its initial HTML metadata
// must be private-admin specific (iOS's share preview does not execute JavaScript).
const fs = require('node:fs');
const path = require('node:path');
const root = __dirname;
const source = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const end = source.indexOf('<style>');
if (end < 0 || !source.includes('window.MCC_ADMIN_APP=') || !source.includes('id="adminShell"')) {
  throw new Error('Unexpected site template; cannot safely generate the admin page.');
}
const originalHead = source.slice(0, end);
const title = 'JMitchell Cattle Co. Admin';
const description = 'Manage cattle listings, buyer relationships and the JMitchell Cattle Co. website.';
const origin = 'https://www.jmitchellcattleco.com';
const image = origin + '/jm-cattle-icon-v4-512.png?brand=5';
const privateHead = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${title}</title>
<meta name="description" content="${description}">
<meta name="robots" content="noindex,nofollow">
<meta name="theme-color" content="#45413c">
<meta name="application-name" content="${title}">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
<meta name="apple-mobile-web-app-title" content="JM Cattle Co.">
<link rel="apple-touch-icon" sizes="180x180" href="/jm-cattle-touch-v4.png?brand=5">
<link rel="icon" id="siteFavicon" type="image/png" sizes="192x192" href="/jm-cattle-icon-v4-192.png?brand=5">
<link rel="manifest" href="/admin-app.webmanifest?v=5">
<meta property="og:type" content="website">
<meta property="og:site_name" content="JMitchell Cattle Co.">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${description}">
<meta property="og:image" content="${image}">
<meta property="og:image:secure_url" content="${image}">
<meta property="og:image:type" content="image/png">
<meta property="og:image:width" content="512">
<meta property="og:image:height" content="512">
<meta property="og:image:alt" content="JMitchell Cattle Co. cream script logo on Urbane Bronze">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${description}">
<meta name="twitter:image" content="${image}">
<script>window.MCC_ADMIN_APP=true;document.documentElement.classList.add('admin-app-mode');</script>
`;
// Preserve any other scripts/links needed for rendering, excluding public SEO
// and the old conditional admin metadata injection.
const preserved = originalHead.match(/<script>try\{if\(JSON\.parse\(localStorage\.getItem\("mcc_site_settings"\)[\s\S]*?<\/script>/)?.[0] || '';
const html = privateHead + preserved + '\n' + source.slice(end);
if (html.includes('property="og:image" content="https://cows-nine.vercel.app/hero-cattle.jpg"')) {
  throw new Error('Public share photo leaked into admin metadata');
}
fs.writeFileSync(path.join(root, 'admin-app.html'), html);
console.log('Generated admin-app.html from current website with independent branded metadata.');
