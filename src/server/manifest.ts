export default function manifest() {
  return {
    name: 'Orlaya - AI Infrastructure Management',
    short_name: 'Orlaya',
    description: 'One endpoint for all your AI providers. Manage keys, monitor usage, and scale effortlessly.',
    start_url: '/',
    display: 'standalone',
    background_color: '#FBFBFC',
    theme_color: '#155243',
    orientation: 'portrait-primary',
    icons: [
      {
        src: '/icons/icon-192.svg',
        sizes: '192x192',
        type: 'image/svg+xml',
      },
      {
        src: '/icons/icon-512.svg',
        sizes: '512x512',
        type: 'image/svg+xml',
      },
      {
        // Dedicated maskable variant: full-bleed base (no transparent corners)
        // and the mark inside the safe zone. See scripts/generate-icons.mjs.
        src: '/icons/icon-512-maskable.svg',
        sizes: '512x512',
        type: 'image/svg+xml',
        purpose: 'maskable',
      },
    ],
  }
}
