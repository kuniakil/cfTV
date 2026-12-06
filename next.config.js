/** @type {import('next').NextConfig} */
/* eslint-disable @typescript-eslint/no-var-requires */

// Serverless 部署（OpenNext adapter）會自行處理 output，
// 且 service worker 與 OpenNext 的 SSR 打包不相容，故在 Serverless 環境停用 PWA。
//
// SERVERLESS_PAGES=1  → 通用的 serverless 分支（Cloudflare Workers / EdgeOne Pages）
// EDGEONE_PAGES=1     → 舊的 EdgeOne 專用旗標（保留相容）
// CLOUDFLARE_PAGES=1  → Cloudflare Workers 專用旗標
const isEdgeOne = process.env.EDGEONE_PAGES === '1';
const isCloudflare = process.env.CLOUDFLARE_PAGES === '1';
const isServerless = isEdgeOne || isCloudflare || process.env.SERVERLESS_PAGES === '1';

const nextConfig = {
  ...(isServerless ? {} : { output: 'standalone' }),
  eslint: {
    dirs: ['src'],
  },

  reactStrictMode: false,
  swcMinify: false,

  experimental: {
    instrumentationHook: process.env.NODE_ENV === 'production',
  },

  // Uncoment to add domain whitelist
  images: {
    unoptimized: true,
    remotePatterns: [
      {
        protocol: 'https',
        hostname: '**',
      },
      {
        protocol: 'http',
        hostname: '**',
      },
    ],
  },

  webpack(config) {
    // Grab the existing rule that handles SVG imports
    const fileLoaderRule = config.module.rules.find((rule) =>
      rule.test?.test?.('.svg')
    );

    config.module.rules.push(
      // Reapply the existing rule, but only for svg imports ending in ?url
      {
        ...fileLoaderRule,
        test: /\.svg$/i,
        resourceQuery: /url/, // *.svg?url
      },
      // Convert all other *.svg imports to React components
      {
        test: /\.svg$/i,
        issuer: { not: /\.(css|scss|sass)$/ },
        resourceQuery: { not: /url/ }, // exclude if *.svg?url
        loader: '@svgr/webpack',
        options: {
          dimensions: false,
          titleProp: true,
        },
      }
    );

    // Modify the file loader rule to ignore *.svg, since we have it handled now.
    fileLoaderRule.exclude = /\.svg$/i;

    config.resolve.fallback = {
      ...config.resolve.fallback,
      net: false,
      tls: false,
      crypto: false,
    };

    return config;
  },
};

// Cloudflare Workers：掛上 OpenNext 的本地 dev 整合（next dev 時走 wrangler）
// 僅在 dev 生效 —— build 期該函式會自行 no-op，但仍避免把 wrangler 拖進設定檔載入路徑。
if (isCloudflare && process.env.NODE_ENV === 'development') {
  const { initOpenNextCloudflareForDev } = require('@opennextjs/cloudflare');
  initOpenNextCloudflareForDev();
}

// Serverless 部署：停用 PWA（service worker 會與 OpenNext SSR 打包衝突）
if (isServerless) {
  module.exports = nextConfig;
} else {
  const withPWA = require('next-pwa')({
    dest: 'public',
    disable: process.env.NODE_ENV === 'development',
    register: true,
    skipWaiting: true,
  });

  module.exports = withPWA(nextConfig);
}
