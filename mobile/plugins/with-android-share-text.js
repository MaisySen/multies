/**
 * Config plugin: bridges Android OS Share Sheet (`Intent.ACTION_SEND` with `EXTRA_TEXT` /
 * `EXTRA_SUBJECT`) in MainActivity.kt into a standard `mymail://share?text=...` VIEW intent
 * before Expo Router / React Native Linking reads it, on both cold-start and warm-start.
 */
const { withMainActivity } = require("expo/config-plugins");

const MARK = "// mymail-android-share-text";

const HELPER_BLOCK = `
  ${MARK}
  private fun rewriteShareIntent(incoming: Intent?) {
    if (incoming == null || incoming.action != Intent.ACTION_SEND) return
    val text = incoming.getStringExtra(Intent.EXTRA_TEXT)?.trim().orEmpty()
    val subject = incoming.getStringExtra(Intent.EXTRA_SUBJECT)?.trim().orEmpty()
    val combined = when {
      subject.isNotEmpty() && text.isNotEmpty() && !text.contains(subject) -> "$subject\\n$text"
      text.isNotEmpty() -> text
      subject.isNotEmpty() -> subject
      else -> ""
    }
    if (combined.isEmpty()) return
    incoming.action = Intent.ACTION_VIEW
    incoming.data = Uri.parse("mymail://share?text=" + Uri.encode(combined))
  }
`;

const ON_NEW_INTENT_BLOCK = `
  override fun onNewIntent(intent: Intent) {
    rewriteShareIntent(intent)
    setIntent(intent)
    super.onNewIntent(intent)
  }
`;

function ensureImport(src, line) {
  if (src.includes(line)) return src;
  return src.replace(/^(package [^\r\n]+\r?\n)/, `$1${line}\n`);
}

function applyAndroidShareText(src) {
  if (src.includes(MARK)) return src;
  let out = src;
  out = ensureImport(out, "import android.content.Intent");
  out = ensureImport(out, "import android.net.Uri");

  // 1. Rewrite cold-start ACTION_SEND intent before super.onCreate(...)
  if (!/override fun onCreate\([\s\S]*?super\.onCreate\(/.test(out)) {
    throw new Error("with-android-share-text: MainActivity.kt did not have an expected onCreate()");
  }
  out = out.replace(
    /(override fun onCreate\([^\)]*\)\s*\{)/,
    `$1\n    rewriteShareIntent(intent)`,
  );

  // 2. Rewrite warm-start ACTION_SEND intent inside onNewIntent (or add onNewIntent if absent)
  if (/override fun onNewIntent\(/.test(out)) {
    out = out.replace(
      /(override fun onNewIntent\(([^:\s\)]+)[^\)]*\)\s*\{)/,
      (_m, sig, paramName) => `${sig}\n    rewriteShareIntent(${paramName})\n    setIntent(${paramName})`,
    );
  } else {
    out = out.replace(/(\r?\n\}\s*)$/, `\n${ON_NEW_INTENT_BLOCK}$1`);
  }

  // 3. Append helper right before the closing brace of MainActivity
  out = out.replace(/(\r?\n\}\s*)$/, `\n${HELPER_BLOCK}$1`);
  return out;
}

module.exports = function withAndroidShareText(config) {
  return withMainActivity(config, (c) => {
    c.modResults.contents = applyAndroidShareText(c.modResults.contents);
    return c;
  });
};
module.exports.applyAndroidShareText = applyAndroidShareText;
