/** @type {import('next').NextConfig} */
const nextConfig = {
  // A second (test) server started from this folder sets NEXT_DIST_DIR (e.g.
  // .next-sandbox) so its dev compile can't overwrite .next, which the
  // workstation's own service serves (that left it with no CSS/JS: 400s).
  distDir: process.env.NEXT_DIST_DIR || '.next',
  typedRoutes: false,
  // Enable instrumentation hook for background services
  experimental: {
    // instrumentationHook is now enabled by default
    // Reduces webpack in-memory cache size during dev — prevents OOM after long sessions
    webpackMemoryOptimizations: true,
  },
  eslint: {
    // Disable ESLint during builds
    ignoreDuringBuilds: true,
  },
  typescript: {
    // Disable type checking during builds
    ignoreBuildErrors: true,
  },
  // Skip trailing slash and middleware URL normalization
  skipTrailingSlashRedirect: true,
  skipMiddlewareUrlNormalize: true,
  // Configure webpack for path mapping
  webpack: (config, { isServer }) => {
    config.resolve.alias = {
      ...config.resolve.alias,
      '@': require('path').resolve(__dirname, 'src'),
    };

    // Mark sharp/ffmpeg-static as external for server-side to prevent webpack
    // bundling issues — ffmpeg-static resolves its binary path via
    // __dirname at runtime, which webpack rewrites when bundled into
    // .next/server/..., producing a path that doesn't exist (ENOENT) in the
    // compiled output directory instead of node_modules/ffmpeg-static/.
    // Marking it external leaves it as a plain require() resolved via real
    // Node module resolution, so __dirname stays correct.
    if (isServer) {
      config.externals = config.externals || [];
      // MBM-384: the system database client (src/lib/system-db.ts) loads its
      // query engine from node_modules/.prisma/system-client, like @prisma/client
      config.externals.push('sharp', 'ffmpeg-static', '.prisma/system-client');
    } else {
      // MBM-384: `@/lib/prisma` reaches some screens through shared helpers
      // (e.g. the receipt builder). Its server-only parts — the per-request
      // organization store (async_hooks) and the system database client —
      // are empty in the browser bundle; they are only used on the server.
      config.resolve.fallback = { ...(config.resolve.fallback || {}), async_hooks: false };
      config.resolve.alias['.prisma/system-client'] = false;
    }

    return config;
  },
  // Add CORS headers for cross-origin authentication
  async headers() {
    return [
      {
        // Apply to all routes
        source: '/(.*)',
        headers: [
          {
            key: 'Access-Control-Allow-Origin',
            value: '*', // Allow all origins for development - restrict in production
          },
          {
            key: 'Access-Control-Allow-Methods',
            value: 'GET, POST, PUT, DELETE, OPTIONS',
          },
          {
            key: 'Access-Control-Allow-Headers',
            value: 'Content-Type, Authorization, X-Requested-With',
          },
          {
            key: 'Access-Control-Allow-Credentials',
            value: 'true',
          },
          {
            key: 'Access-Control-Expose-Headers',
            value: 'Content-Disposition, Content-Type',
          },
        ],
      },
      // MBM-298 — enables crossOriginIsolated mode (multi-threaded WASM) for
      // @imgly/background-removal's ONNX model, used by the product-photo
      // camera/crop pipeline. Without this it silently falls back to
      // single-threaded WASM and routinely exceeds the pipeline's own
      // timeout on real mobile devices. Scoped to only the pages that
      // actually render that pipeline (inventory item editors + POS "quick
      // edit" image upload) rather than site-wide, since
      // Cross-Origin-Embedder-Policy: require-corp can block cross-origin
      // images/scripts/embeds elsewhere in the app (device-integration and
      // Electron code paths) that aren't safe to test exhaustively here.
      {
        source: '/:business(restaurant|grocery|hardware|clothing)/inventory/:path*',
        headers: [
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
          { key: 'Cross-Origin-Embedder-Policy', value: 'require-corp' },
        ],
      },
      {
        source: '/:business(restaurant|grocery|hardware|clothing|universal)/pos/:path*',
        headers: [
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
          { key: 'Cross-Origin-Embedder-Policy', value: 'require-corp' },
        ],
      },
      {
        source: '/hardware/tools',
        headers: [
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
          { key: 'Cross-Origin-Embedder-Policy', value: 'require-corp' },
        ],
      },
      {
        source: '/inventory/:path*',
        headers: [
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
          { key: 'Cross-Origin-Embedder-Policy', value: 'require-corp' },
        ],
      },
      {
        source: '/vehicle-service/parts/:path*',
        headers: [
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
          { key: 'Cross-Origin-Embedder-Policy', value: 'require-corp' },
        ],
      },
    ]
  },
}

module.exports = nextConfig