/**
 * WebCrypto XML Digital Signature (XMLDSig) & SAML 2.0 assertion verifier.
 * Runs identically on Cloudflare Workers and Node 20+ with zero native addons.
 */
import { fromB64, safeEqual, toB64 } from "./crypto";
import { unauthorized } from "./errors";

const subtle = globalThis.crypto.subtle;
const SKEW_MS = 5 * 60_000;
const SEEN_ASSERTIONS = new Map<string, number>();

export function resetSamlReplayCacheForTests() {
  SEEN_ASSERTIONS.clear();
}

function recordAssertionId(id: string, expiresAtMs: number, nowMs: number) {
  if (SEEN_ASSERTIONS.size > 4096) {
    for (const [k, exp] of SEEN_ASSERTIONS) {
      if (exp <= nowMs) SEEN_ASSERTIONS.delete(k);
    }
    if (SEEN_ASSERTIONS.size > 4096) SEEN_ASSERTIONS.clear();
  }
  const prev = SEEN_ASSERTIONS.get(id);
  if (prev !== undefined && prev > nowMs) {
    throw unauthorized("SAML assertion has already been used.");
  }
  SEEN_ASSERTIONS.set(id, expiresAtMs);
}

// ---------------------------------------------------------------------------
// Minimal strict XML parser & Exclusive C14N
// ---------------------------------------------------------------------------

export interface XmlNode {
  name: string;
  localName: string;
  prefix: string;
  attrs: Record<string, string>;
  nsDecls: Record<string, string>;
  inScopeNs: Record<string, string>;
  children: Array<XmlNode | string>;
}

function unescapeXml(s: string): string {
  return s
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");
}

function escapeC14nText(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\r/g, "&#xD;");
}

function escapeC14nAttr(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/"/g, "&quot;")
    .replace(/\t/g, "&#x9;")
    .replace(/\n/g, "&#xA;")
    .replace(/\r/g, "&#xD;");
}

function splitQName(qname: string): { prefix: string; localName: string } {
  const idx = qname.indexOf(":");
  if (idx <= 0) return { prefix: "", localName: qname };
  return { prefix: qname.slice(0, idx), localName: qname.slice(idx + 1) };
}

export function parseXmlStrict(xmlInput: string): XmlNode {
  const xml = xmlInput.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (/<!DOCTYPE\b|<!ENTITY\b/i.test(xml)) {
    throw unauthorized("XML DTD and entity declarations are not permitted.");
  }
  const len = xml.length;
  let pos = 0;

  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;
  const seenIds = new Set<string>();

  const skipDeclOrComment = () => {
    while (pos < len) {
      if (xml.startsWith("<?", pos)) {
        const end = xml.indexOf("?>", pos + 2);
        if (end < 0) throw unauthorized("Malformed XML processing instruction.");
        pos = end + 2;
      } else if (xml.startsWith("<!--", pos)) {
        const end = xml.indexOf("-->", pos + 4);
        if (end < 0) throw unauthorized("Malformed XML comment.");
        pos = end + 3;
      } else {
        break;
      }
    }
  };

  while (pos < len) {
    skipDeclOrComment();
    if (pos >= len) break;
    if (xml.startsWith("<![CDATA[", pos)) {
      const end = xml.indexOf("]]>", pos + 9);
      if (end < 0) throw unauthorized("Malformed XML CDATA section.");
      const cdata = xml.slice(pos + 9, end);
      if (stack.length) stack[stack.length - 1]!.children.push(cdata);
      pos = end + 3;
      continue;
    }
    const lt = xml.indexOf("<", pos);
    if (lt > pos || lt === -1) {
      const text = xml.slice(pos, lt === -1 ? len : lt);
      if (stack.length && text.length) stack[stack.length - 1]!.children.push(unescapeXml(text));
      if (lt === -1) break;
      pos = lt;
    }
    if (xml[pos + 1] === "?" || xml.startsWith("<!--", pos)) continue;
    if (xml[pos + 1] === "/") {
      const gt = xml.indexOf(">", pos + 2);
      if (gt < 0) throw unauthorized("Malformed XML closing tag.");
      const closeName = xml.slice(pos + 2, gt).trim();
      const top = stack.pop();
      if (!top || top.name !== closeName) throw unauthorized("Mismatched XML closing tag.");
      pos = gt + 1;
      continue;
    }
    // Start tag
    let i = pos + 1;
    let inQuote: string | null = null;
    while (i < len) {
      const ch = xml[i]!;
      if (inQuote) {
        if (ch === inQuote) inQuote = null;
      } else {
        if (ch === '"' || ch === "'") inQuote = ch;
        else if (ch === ">") break;
      }
      i++;
    }
    if (i >= len || xml[i] !== ">") throw unauthorized("Unterminated XML start tag.");
    let tagBody = xml.slice(pos + 1, i);
    const selfClosing = tagBody.endsWith("/");
    if (selfClosing) tagBody = tagBody.slice(0, -1);

    const nameMatch = /^([^\s/>]+)/.exec(tagBody);
    if (!nameMatch) throw unauthorized("Invalid XML element name.");
    const name = nameMatch[1]!;
    const { prefix, localName } = splitQName(name);
    const attrStr = tagBody.slice(name.length);
    const attrs: Record<string, string> = {};
    const nsDecls: Record<string, string> = {};
    const attrRe = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
    let m: RegExpExecArray | null;
    while ((m = attrRe.exec(attrStr)) !== null) {
      const aName = m[1]!;
      const aVal = unescapeXml(m[2] ?? m[3] ?? "");
      if (aName === "xmlns") {
        nsDecls[""] = aVal;
      } else if (aName.startsWith("xmlns:")) {
        nsDecls[aName.slice(6)] = aVal;
      } else {
        attrs[aName] = aVal;
        if (aName === "ID" || aName === "Id" || aName === "id") {
          if (seenIds.has(aVal)) throw unauthorized("Duplicate XML ID detected in SAML response.");
          seenIds.add(aVal);
        }
      }
    }

    const parent = stack.length ? stack[stack.length - 1]! : null;
    const inScopeNs: Record<string, string> = { ...(parent?.inScopeNs ?? {}), ...nsDecls };
    const node: XmlNode = { name, localName, prefix, attrs, nsDecls, inScopeNs, children: [] };
    if (parent) parent.children.push(node);
    else if (!root) root = node;
    else throw unauthorized("Multiple XML root elements are not permitted.");

    if (!selfClosing) stack.push(node);
    pos = i + 1;
  }

  if (stack.length || !root) throw unauthorized("Truncated SAML XML payload.");
  return root;
}

function childElements(node: XmlNode): XmlNode[] {
  return node.children.filter((c): c is XmlNode => typeof c !== "string");
}

function findAll(node: XmlNode, localName: string): XmlNode[] {
  const out: XmlNode[] = [];
  const walk = (n: XmlNode) => {
    if (n.localName === localName) out.push(n);
    for (const c of childElements(n)) walk(c);
  };
  walk(node);
  return out;
}

function nodeText(node: XmlNode): string {
  let out = "";
  for (const c of node.children) {
    out += typeof c === "string" ? c : nodeText(c);
  }
  return out;
}

function idOf(node: XmlNode): string | null {
  return node.attrs.ID ?? node.attrs.Id ?? node.attrs.id ?? null;
}

export function c14nExclusive(
  node: XmlNode,
  opts: { skip?: XmlNode; inclusivePrefixes?: Set<string> } = {},
  renderedNs: Record<string, string> = {},
): string {
  if (opts.skip && node === opts.skip) return "";

  const neededPrefixes = new Set<string>();
  neededPrefixes.add(node.prefix);
  for (const aName of Object.keys(node.attrs)) {
    const { prefix } = splitQName(aName);
    if (prefix) neededPrefixes.add(prefix);
  }
  if (opts.inclusivePrefixes) {
    for (const p of opts.inclusivePrefixes) {
      if (node.inScopeNs[p] !== undefined) neededPrefixes.add(p);
    }
  }

  const nextRendered = { ...renderedNs };
  const nsEntries: Array<[string, string]> = [];
  for (const p of neededPrefixes) {
    if (p === "xml") continue;
    const uri = node.inScopeNs[p] ?? "";
    if (p === "" && uri === "" && (nextRendered[""] === undefined || nextRendered[""] === "")) continue;
    if (nextRendered[p] !== uri) {
      nextRendered[p] = uri;
      nsEntries.push([p, uri]);
    }
  }
  nsEntries.sort((a, b) => (a[0] === "" ? -1 : b[0] === "" ? 1 : a[0].localeCompare(b[0])));

  const attrEntries = Object.entries(node.attrs).map(([k, v]) => {
    const { prefix, localName } = splitQName(k);
    const ns = prefix ? node.inScopeNs[prefix] ?? "" : "";
    return { k, v, ns, localName };
  });
  attrEntries.sort((a, b) => {
    if (a.ns !== b.ns) return a.ns < b.ns ? -1 : 1;
    return a.localName < b.localName ? -1 : a.localName > b.localName ? 1 : 0;
  });

  let out = `<${node.name}`;
  for (const [p, uri] of nsEntries) {
    out += p === "" ? ` xmlns="${escapeC14nAttr(uri)}"` : ` xmlns:${p}="${escapeC14nAttr(uri)}"`;
  }
  for (const a of attrEntries) {
    out += ` ${a.k}="${escapeC14nAttr(a.v)}"`;
  }
  out += ">";
  for (const ch of node.children) {
    out += typeof ch === "string" ? escapeC14nText(ch) : c14nExclusive(ch, opts, nextRendered);
  }
  out += `</${node.name}>`;
  return out;
}

// ---------------------------------------------------------------------------
// Minimal ASN.1 DER X.509 Certificate -> SPKI extractor
// ---------------------------------------------------------------------------

interface DerTlv {
  tag: number;
  start: number;
  contentStart: number;
  end: number;
}

function readDer(bytes: Uint8Array, offset: number): DerTlv {
  if (offset >= bytes.length) throw unauthorized("Malformed X.509 certificate.");
  const tag = bytes[offset]!;
  let pos = offset + 1;
  if (pos >= bytes.length) throw unauthorized("Malformed X.509 certificate.");
  const lenByte = bytes[pos++]!;
  let len = 0;
  if ((lenByte & 0x80) === 0) {
    len = lenByte;
  } else {
    const numOctets = lenByte & 0x7f;
    if (numOctets === 0 || numOctets > 4 || pos + numOctets > bytes.length) {
      throw unauthorized("Malformed X.509 certificate length.");
    }
    for (let i = 0; i < numOctets; i++) len = (len << 8) | bytes[pos++]!;
  }
  const end = pos + len;
  if (end > bytes.length) throw unauthorized("Truncated X.509 certificate.");
  return { tag, start: offset, contentStart: pos, end };
}

function derChildren(bytes: Uint8Array, parent: DerTlv): DerTlv[] {
  const out: DerTlv[] = [];
  let p = parent.contentStart;
  while (p < parent.end) {
    const tlv = readDer(bytes, p);
    out.push(tlv);
    p = tlv.end;
  }
  return out;
}

function normalizePemBody(pem: string): string {
  return pem.replace(/-----BEGIN[^-]+-----/g, "").replace(/-----END[^-]+-----/g, "").replace(/\s+/g, "");
}

function decodeOid(bytes: Uint8Array, tlv: DerTlv): string {
  const slice = bytes.subarray(tlv.contentStart, tlv.end);
  if (!slice.length) return "";
  const first = slice[0]!;
  const parts = [Math.floor(first / 40), first % 40];
  let val = 0;
  for (let i = 1; i < slice.length; i++) {
    const b = slice[i]!;
    val = (val << 7) | (b & 0x7f);
    if ((b & 0x80) === 0) {
      parts.push(val);
      val = 0;
    }
  }
  return parts.join(".");
}

interface ParsedPublicKey {
  spki: Uint8Array<ArrayBuffer>;
  keyType: "rsa" | "ecdsa";
  namedCurve?: "P-256" | "P-384";
}

function extractPublicKeyFromCertPem(pem: string): ParsedPublicKey {
  const body = normalizePemBody(pem);
  if (!body) throw unauthorized("Configured SAML X.509 certificate is empty.");
  let der: Uint8Array<ArrayBuffer>;
  try {
    der = fromB64(body);
  } catch {
    throw unauthorized("Configured SAML X.509 certificate is not valid base64/PEM.");
  }
  const cert = readDer(der, 0);
  if (cert.tag !== 0x30) throw unauthorized("Invalid X.509 Certificate ASN.1 structure.");
  const certParts = derChildren(der, cert);
  const tbs = certParts[0];
  if (!tbs || tbs.tag !== 0x30) throw unauthorized("Invalid TBSCertificate ASN.1 structure.");
  const tbsParts = derChildren(der, tbs);
  // TBSCertificate: optional [0] version (tag 0xa0), serial, sigAlg, issuer, validity, subject, spki
  const idx = tbsParts[0]?.tag === 0xa0 ? 6 : 5;
  const spkiTlv = tbsParts[idx];
  if (!spkiTlv || spkiTlv.tag !== 0x30) throw unauthorized("SubjectPublicKeyInfo missing from X.509 certificate.");
  const spkiChildren = derChildren(der, spkiTlv);
  const algIdTlv = spkiChildren[0];
  if (!algIdTlv || algIdTlv.tag !== 0x30) throw unauthorized("SPKI AlgorithmIdentifier missing.");
  const algChildren = derChildren(der, algIdTlv);
  const algOid = algChildren[0] ? decodeOid(der, algChildren[0]) : "";
  const spkiBytes = new Uint8Array(spkiTlv.end - spkiTlv.start);
  spkiBytes.set(der.subarray(spkiTlv.start, spkiTlv.end));

  if (algOid === "1.2.840.113549.1.1.1") {
    return { spki: spkiBytes, keyType: "rsa" };
  }
  if (algOid === "1.2.840.10045.2.1") {
    const curveOid = algChildren[1] ? decodeOid(der, algChildren[1]) : "";
    const namedCurve = curveOid === "1.2.840.10045.3.1.7" ? "P-256" : curveOid === "1.3.132.0.34" ? "P-384" : undefined;
    if (!namedCurve) throw unauthorized("Unsupported ECDSA curve in SAML certificate.");
    return { spki: spkiBytes, keyType: "ecdsa", namedCurve };
  }
  throw unauthorized("Unsupported public key algorithm in SAML certificate.");
}

function derEcdsaToP1363(sig: Uint8Array, partLen: number): Uint8Array<ArrayBuffer> {
  const seq = readDer(sig, 0);
  if (seq.tag !== 0x30) return new Uint8Array(sig);
  const items = derChildren(sig, seq);
  if (items.length !== 2) throw unauthorized("Malformed ECDSA signature.");
  const out = new Uint8Array(partLen * 2);
  for (let i = 0; i < 2; i++) {
    let part = sig.subarray(items[i]!.contentStart, items[i]!.end);
    while (part.length > partLen && part[0] === 0) part = part.subarray(1);
    if (part.length > partLen) throw unauthorized("Invalid ECDSA signature integer width.");
    out.set(part, i * partLen + (partLen - part.length));
  }
  return out;
}

function digestAlgoFromUri(uri: string): "SHA-1" | "SHA-256" | "SHA-384" | "SHA-512" {
  const u = uri.toLowerCase();
  if (u.endsWith("#sha256") || u.endsWith("#rsa-sha256") || u.endsWith("#ecdsa-sha256")) return "SHA-256";
  if (u.endsWith("#sha384") || u.endsWith("#rsa-sha384") || u.endsWith("#ecdsa-sha384")) return "SHA-384";
  if (u.endsWith("#sha512") || u.endsWith("#rsa-sha512") || u.endsWith("#ecdsa-sha512")) return "SHA-512";
  if (u.endsWith("#sha1") || u.endsWith("#rsa-sha1") || u.endsWith("#ecdsa-sha1")) return "SHA-1";
  throw unauthorized("Unsupported SAML XMLDSig digest or signature algorithm.");
}

// ---------------------------------------------------------------------------
// Verified SAML 2.0 Response Verification
// ---------------------------------------------------------------------------

export interface VerifiedSamlAssertion {
  email: string;
  name: string | null;
  assertionId: string | null;
}

const enc = new TextEncoder();

export async function verifySamlResponse(opts: {
  xml: string;
  certPem: string;
  expectedIssuer?: string | null;
  acceptedAudiences?: string[];
  acceptedRecipients?: string[];
  nowMs?: number;
}): Promise<VerifiedSamlAssertion> {
  const nowMs = opts.nowMs ?? Date.now();
  const root = parseXmlStrict(opts.xml);
  if (root.localName !== "Response") {
    throw unauthorized("SAML payload root must be a SAML 2.0 Response.");
  }

  const statuses = findAll(root, "StatusCode");
  if (!statuses.some((s) => s.attrs.Value === "urn:oasis:names:tc:SAML:2.0:status:Success")) {
    throw unauthorized("SAML response did not indicate Success.");
  }

  // Locate direct Signature on Response OR inside its single Assertion.
  const directAssertions = childElements(root).filter((c) => c.localName === "Assertion");
  if (directAssertions.length !== 1) {
    throw unauthorized("SAML response must contain exactly one Assertion.");
  }
  const assertion = directAssertions[0]!;
  const responseSig = childElements(root).find((c) => c.localName === "Signature") ?? null;
  const assertionSig = childElements(assertion).find((c) => c.localName === "Signature") ?? null;
  const sig = assertionSig ?? responseSig;
  if (!sig) {
    throw unauthorized("Unsigned SAML responses are rejected.");
  }

  // If embedded X509Certificate exists in the Signature, verify it matches configured cert.
  const embeddedCert = findAll(sig, "X509Certificate")[0];
  if (embeddedCert && normalizePemBody(nodeText(embeddedCert)) !== normalizePemBody(opts.certPem)) {
    throw unauthorized("SAML response X.509 certificate does not match the configured IdP certificate.");
  }

  const signedInfo = childElements(sig).find((c) => c.localName === "SignedInfo");
  const sigValueNode = childElements(sig).find((c) => c.localName === "SignatureValue");
  if (!signedInfo || !sigValueNode) {
    throw unauthorized("SAML XMLDSig Signature is missing SignedInfo or SignatureValue.");
  }

  const sigMethodNode = childElements(signedInfo).find((c) => c.localName === "SignatureMethod");
  const sigAlg = digestAlgoFromUri(sigMethodNode?.attrs.Algorithm ?? "");

  const refs = childElements(signedInfo).filter((c) => c.localName === "Reference");
  if (refs.length !== 1) {
    throw unauthorized("SAML XMLDSig SignedInfo must contain exactly one Reference.");
  }
  const ref = refs[0]!;
  const refUri = ref.attrs.URI ?? "";
  if (!refUri.startsWith("#") || refUri.length < 2) {
    throw unauthorized("SAML XMLDSig Reference must target an explicit element ID.");
  }
  const targetId = refUri.slice(1);
  const signedTarget = assertionSig ? assertion : root;
  if (idOf(signedTarget) !== targetId) {
    throw unauthorized("SAML XMLDSig Reference does not match the enclosing signed SAML element.");
  }

  const digestMethodNode = childElements(ref).find((c) => c.localName === "DigestMethod");
  const digestValueNode = childElements(ref).find((c) => c.localName === "DigestValue");
  if (!digestMethodNode || !digestValueNode) {
    throw unauthorized("SAML XMLDSig Reference is missing DigestMethod or DigestValue.");
  }
  const refHashAlg = digestAlgoFromUri(digestMethodNode.attrs.Algorithm ?? "");

  // Collect InclusiveNamespaces PrefixList if declared on c14n transforms
  const refInc = new Set<string>();
  for (const inc of findAll(ref, "InclusiveNamespaces")) {
    for (const p of (inc.attrs.PrefixList ?? "").split(/\s+/)) if (p && p !== "#default") refInc.add(p);
  }
  const siInc = new Set<string>();
  const c14nMethod = childElements(signedInfo).find((c) => c.localName === "CanonicalizationMethod");
  if (c14nMethod) {
    for (const inc of findAll(c14nMethod, "InclusiveNamespaces")) {
      for (const p of (inc.attrs.PrefixList ?? "").split(/\s+/)) if (p && p !== "#default") siInc.add(p);
    }
  }

  // 1. Verify DigestValue over canonicalized target with enveloping <ds:Signature> excluded
  const targetCanon = c14nExclusive(signedTarget, { skip: sig, inclusivePrefixes: refInc });
  const digestBuf = await subtle.digest(refHashAlg, enc.encode(targetCanon));
  const computedDigestB64 = toB64(digestBuf);
  const expectedDigestB64 = nodeText(digestValueNode).replace(/\s+/g, "");
  if (!safeEqual(computedDigestB64, expectedDigestB64)) {
    throw unauthorized("SAML assertion digest verification failed.");
  }

  // 2. Verify cryptographic signature over canonicalized <ds:SignedInfo>
  const parsedKey = extractPublicKeyFromCertPem(opts.certPem);
  const siCanon = c14nExclusive(signedInfo, { inclusivePrefixes: siInc });
  let sigBytes: Uint8Array<ArrayBuffer>;
  try {
    sigBytes = fromB64(nodeText(sigValueNode).replace(/\s+/g, ""));
  } catch {
    throw unauthorized("Malformed SAML SignatureValue.");
  }

  let verified: boolean;
  if (parsedKey.keyType === "rsa") {
    const key = await subtle.importKey("spki", parsedKey.spki, { name: "RSASSA-PKCS1-v1_5", hash: sigAlg }, false, ["verify"]);
    verified = await subtle.verify("RSASSA-PKCS1-v1_5", key, sigBytes, enc.encode(siCanon));
  } else {
    const key = await subtle.importKey("spki", parsedKey.spki, { name: "ECDSA", namedCurve: parsedKey.namedCurve! }, false, ["verify"]);
    const p1363 = derEcdsaToP1363(sigBytes, parsedKey.namedCurve === "P-384" ? 48 : 32);
    verified = await subtle.verify({ name: "ECDSA", hash: sigAlg }, key, p1363, enc.encode(siCanon));
  }
  if (!verified) {
    throw unauthorized("SAML XML digital signature verification failed.");
  }

  // 3. Extract identity & validate SAML conditions exclusively from the verified assertion
  if (opts.expectedIssuer) {
    const issuerNode = assertionSig
      ? childElements(assertion).find((c) => c.localName === "Issuer")
      : childElements(assertion).find((c) => c.localName === "Issuer") ?? childElements(root).find((c) => c.localName === "Issuer");
    if (!issuerNode || nodeText(issuerNode).trim() !== opts.expectedIssuer.trim()) {
      throw unauthorized("SAML Issuer does not match the configured IdP Entity ID.");
    }
  }

  let expiresAtMs = nowMs + 5 * 60_000;
  const conditions = childElements(assertion).find((c) => c.localName === "Conditions");
  if (conditions) {
    if (conditions.attrs.NotBefore) {
      const nb = Date.parse(conditions.attrs.NotBefore);
      if (!Number.isFinite(nb) || nowMs + SKEW_MS < nb) {
        throw unauthorized("SAML assertion is not valid yet.");
      }
    }
    if (conditions.attrs.NotOnOrAfter) {
      const noa = Date.parse(conditions.attrs.NotOnOrAfter);
      if (!Number.isFinite(noa) || nowMs - SKEW_MS >= noa) {
        throw unauthorized("SAML assertion has expired.");
      }
      expiresAtMs = noa + SKEW_MS;
    }
    if (opts.acceptedAudiences?.length) {
      const auds = findAll(conditions, "Audience").map((a) => nodeText(a).trim()).filter(Boolean);
      if (auds.length && !auds.some((a) => opts.acceptedAudiences!.includes(a))) {
        throw unauthorized("SAML assertion Audience does not match this service provider.");
      }
    }
  }

  const subject = childElements(assertion).find((c) => c.localName === "Subject");
  if (subject) {
    for (const scd of findAll(subject, "SubjectConfirmationData")) {
      if (scd.attrs.NotOnOrAfter) {
        const noa = Date.parse(scd.attrs.NotOnOrAfter);
        if (!Number.isFinite(noa) || nowMs - SKEW_MS >= noa) {
          throw unauthorized("SAML subject confirmation has expired.");
        }
        expiresAtMs = Math.min(expiresAtMs, noa + SKEW_MS);
      }
      if (scd.attrs.Recipient && opts.acceptedRecipients?.length && !opts.acceptedRecipients.includes(scd.attrs.Recipient.trim())) {
        throw unauthorized("SAML Recipient URL does not match this ACS endpoint.");
      }
    }
  }

  const assertionId = idOf(assertion);
  if (assertionId) {
    recordAssertionId(assertionId, expiresAtMs, nowMs);
  }

  let email: string | null = null;
  if (subject) {
    const nameId = childElements(subject).find((c) => c.localName === "NameID");
    const v = nameId ? nodeText(nameId).trim() : "";
    if (v.includes("@")) email = v;
  }
  const attrStmt = childElements(assertion).find((c) => c.localName === "AttributeStatement");
  if (attrStmt && (!email || !email.includes("@"))) {
    for (const attr of childElements(attrStmt).filter((c) => c.localName === "Attribute")) {
      const n = (attr.attrs.Name ?? "").toLowerCase();
      if (n === "email" || n === "mail" || n === "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress") {
        const val = childElements(attr).find((c) => c.localName === "AttributeValue");
        const v = val ? nodeText(val).trim() : "";
        if (v.includes("@")) { email = v; break; }
      }
    }
  }
  if (!email || !email.includes("@")) {
    throw unauthorized("SAML assertion is missing an email NameID or email attribute.");
  }

  let name: string | null = null;
  if (attrStmt) {
    for (const attr of childElements(attrStmt).filter((c) => c.localName === "Attribute")) {
      const n = (attr.attrs.Name ?? "").toLowerCase();
      if (n === "displayname" || n === "name" || n === "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name") {
        const val = childElements(attr).find((c) => c.localName === "AttributeValue");
        const v = val ? nodeText(val).trim() : "";
        if (v) { name = v; break; }
      }
    }
  }

  return { email, name, assertionId };
}
