/**
 * Product branding for the UI.
 *
 * To rebrand or white-label the app, change these values together with
 * `src-tauri/src/branding.rs` and `src-tauri/tauri.conf.json`.
 */
export const BRAND = {
  /** Full product name. Software names take an underscore (brand rule). */
  productName: 'Neato_Rewind',
  /** Wordmark halves: rendered as PREFIX + orange "_" + SUFFIX. */
  wordmarkPrefix: 'Neato',
  wordmarkSuffix: 'Rewind',
  companyName: 'Neato Ventures',
  tagline: 'The future is neato',
  description: 'Private AI meeting recorder, transcripts and summaries',
  websiteUrl: 'https://www.neatoventures.com',
  supportEmail: 'hello@neatoventures.com',
  /** Must be an HTTPS URL: the native link opener rejects other schemes. */
  privacyPolicyUrl: 'https://github.com/markhiltonapps/meetily/blob/main/PRIVACY_POLICY.md',
  /** Mascot image (transparent PNG, square). Replace public/mascot.png to change it. */
  mascotSrc: '/mascot.png',
  /** The same image with the eyes closed, shown for a moment when the mascot blinks. */
  mascotBlinkSrc: '/mascot-blink.png',
  mascotAlt: 'Neato_Rewind mascot',
} as const;
