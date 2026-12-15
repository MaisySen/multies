/**
 * Curated Stock Media Collections & Workspace Upload Library (Forms v3).
 * Provides attribution-safe, fast-loading high-aesthetic SVG/gradient media collections
 * plus workspace uploaded images from form_uploads with zero external API keys required.
 */
import { and, desc, eq, like } from "drizzle-orm";
import type { Deps } from "../../context";
import { formUploads } from "../../db/schema";

export interface MediaAssetItem {
  id: string;
  title: string;
  category: string;
  categoryLabel: string;
  url: string;
  thumbnailUrl: string;
  alt: string;
  tags: string[];
  palette: [string, string, string];
  aspectRatio: "16:9" | "4:3" | "1:1";
  source: "curated" | "workspace";
}

export interface MediaCollection {
  id: string;
  name: string;
  description: string;
  items: MediaAssetItem[];
}

function svgDataUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg.replace(/\s+/g, " ").trim())}`;
}

function gradientArtwork(opts: {
  c1: string;
  c2: string;
  c3: string;
  accent: string;
  shape: "arch" | "rings" | "mesh" | "waves" | "grid" | "botanical" | "prism";
}): string {
  const shapes: Record<typeof opts.shape, string> = {
    arch: `<rect x="460" y="90" width="280" height="450" rx="140" fill="${opts.accent}" fill-opacity="0.22"/><circle cx="240" cy="180" r="110" fill="${opts.c3}" fill-opacity="0.25"/>`,
    rings: `<circle cx="960" cy="160" r="240" fill="none" stroke="${opts.accent}" stroke-opacity="0.28" stroke-width="2"/><circle cx="960" cy="160" r="160" fill="none" stroke="${opts.accent}" stroke-opacity="0.38" stroke-width="2"/><circle cx="220" cy="480" r="190" fill="${opts.c3}" fill-opacity="0.2"/>`,
    mesh: `<circle cx="260" cy="180" r="260" fill="${opts.c3}" fill-opacity="0.45"/><circle cx="940" cy="440" r="300" fill="${opts.accent}" fill-opacity="0.38"/>`,
    waves: `<path d="M0 420 Q300 310 600 410 T1200 370 L1200 630 L0 630 Z" fill="${opts.accent}" fill-opacity="0.24"/><path d="M0 490 Q320 400 640 480 T1200 450 L1200 630 L0 630 Z" fill="${opts.c3}" fill-opacity="0.3"/>`,
    grid: `<g stroke="${opts.accent}" stroke-opacity="0.16" stroke-width="1"><line x1="200" y1="0" x2="200" y2="630"/><line x1="400" y1="0" x2="400" y2="630"/><line x1="600" y1="0" x2="600" y2="630"/><line x1="800" y1="0" x2="800" y2="630"/><line x1="1000" y1="0" x2="1000" y2="630"/><line x1="0" y1="160" x2="1200" y2="160"/><line x1="0" y1="320" x2="1200" y2="320"/><line x1="0" y1="480" x2="1200" y2="480"/></g><rect x="600" y="160" width="200" height="160" fill="${opts.accent}" fill-opacity="0.22"/>`,
    botanical: `<ellipse cx="920" cy="240" rx="180" ry="70" transform="rotate(-32 920 240)" fill="${opts.accent}" fill-opacity="0.25"/><ellipse cx="860" cy="360" rx="150" ry="56" transform="rotate(18 860 360)" fill="${opts.c3}" fill-opacity="0.28"/><path d="M740 580 Q860 360 1040 120" fill="none" stroke="${opts.accent}" stroke-opacity="0.45" stroke-width="3"/>`,
    prism: `<polygon points="180,540 560,90 940,540" fill="${opts.accent}" fill-opacity="0.18"/><polygon points="480,540 820,160 1120,540" fill="${opts.c3}" fill-opacity="0.24"/>`,
  };

  return svgDataUri(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 630" width="1200" height="630">` +
      `<defs><linearGradient id="g" x1="0%" y1="0%" x2="100%" y2="100%">` +
      `<stop offset="0%" stop-color="${opts.c1}"/><stop offset="55%" stop-color="${opts.c2}"/><stop offset="100%" stop-color="${opts.c3}"/>` +
      `</linearGradient></defs>` +
      `<rect width="1200" height="630" fill="url(#g)"/>` +
      shapes[opts.shape] +
      `</svg>`,
  );
}

interface RawCollectionSpec {
  id: string;
  name: string;
  description: string;
  items: Array<{
    id: string;
    title: string;
    alt: string;
    tags: string[];
    c1: string;
    c2: string;
    c3: string;
    accent: string;
    shape: "arch" | "rings" | "mesh" | "waves" | "grid" | "botanical" | "prism";
  }>;
}

const RAW_COLLECTIONS: RawCollectionSpec[] = [
  {
    id: "editorial_minimal",
    name: "Editorial Minimal",
    description: "Warm paper tones and subtle architectural lines for clean editorial forms.",
    items: [
      {
        id: "ed_linen_arch",
        title: "Linen Arch",
        alt: "Warm linen paper backdrop with minimalist arch silhouette",
        tags: ["editorial", "minimal", "paper", "warm", "clean", "linen"],
        c1: "#faf8f5",
        c2: "#f3ede4",
        c3: "#e7dfd3",
        accent: "#8c7a6b",
        shape: "arch",
      },
      {
        id: "ed_alabaster_grid",
        title: "Alabaster Grid",
        alt: "Off-white alabaster surface with delicate Swiss typographic grid",
        tags: ["editorial", "minimal", "grid", "swiss", "white", "clean"],
        c1: "#ffffff",
        c2: "#f8f7f4",
        c3: "#eeece6",
        accent: "#1f2937",
        shape: "grid",
      },
      {
        id: "ed_sandstone_rings",
        title: "Sandstone Rings",
        alt: "Soft stone backdrop with fine concentric editorial rings",
        tags: ["editorial", "stone", "minimal", "beige", "rings"],
        c1: "#f5f2eb",
        c2: "#ebe5d8",
        c3: "#dfd6c5",
        accent: "#6b5d4d",
        shape: "rings",
      },
    ],
  },
  {
    id: "studio_light",
    name: "Studio Light",
    description: "Airy daylight gradients built for high-contrast forms and welcome screens.",
    items: [
      {
        id: "st_morning_mist",
        title: "Morning Mist",
        alt: "Bright cool daylight studio wash with soft cloud curve",
        tags: ["studio", "light", "bright", "airy", "daylight", "blue"],
        c1: "#f8fbff",
        c2: "#eaf2ff",
        c3: "#dce9ff",
        accent: "#3b82f6",
        shape: "waves",
      },
      {
        id: "st_porcelain_glow",
        title: "Porcelain Glow",
        alt: "Soft porcelain daylight surface with subtle radiant bloom",
        tags: ["studio", "light", "porcelain", "soft", "clean"],
        c1: "#ffffff",
        c2: "#f4f6fb",
        c3: "#e8edf7",
        accent: "#6366f1",
        shape: "mesh",
      },
      {
        id: "st_pearl_prism",
        title: "Pearl Prism",
        alt: "Crisp white studio frame with soft geometric prism highlight",
        tags: ["studio", "light", "prism", "minimal", "white"],
        c1: "#fcfcfd",
        c2: "#f1f5f9",
        c3: "#e2e8f0",
        accent: "#0ea5e9",
        shape: "prism",
      },
    ],
  },
  {
    id: "dark_architectural",
    name: "Dark Architectural",
    description: "Moody obsidian and slate surfaces with crisp structural geometry.",
    items: [
      {
        id: "da_obsidian_grid",
        title: "Obsidian Grid",
        alt: "Deep slate and obsidian background with precision architectural grid",
        tags: ["dark", "architectural", "obsidian", "slate", "tech", "grid"],
        c1: "#090d16",
        c2: "#111827",
        c3: "#1e293b",
        accent: "#38bdf8",
        shape: "grid",
      },
      {
        id: "da_graphite_arch",
        title: "Graphite Arch",
        alt: "Charcoal architectural backdrop with luminous stone arch",
        tags: ["dark", "architectural", "graphite", "charcoal", "luxury"],
        c1: "#111113",
        c2: "#1c1c21",
        c3: "#2a2a32",
        accent: "#e2e8f0",
        shape: "arch",
      },
      {
        id: "da_midnight_rings",
        title: "Midnight Orbit",
        alt: "Midnight navy surface with fine metallic orbital lines",
        tags: ["dark", "navy", "midnight", "modern", "rings"],
        c1: "#070b1a",
        c2: "#0f172a",
        c3: "#1e1b4b",
        accent: "#818cf8",
        shape: "rings",
      },
    ],
  },
  {
    id: "nature_botanical",
    name: "Nature & Botanical",
    description: "Organic sage, eucalyptus, and coastal greens for calm brand experiences.",
    items: [
      {
        id: "nb_sage_leaf",
        title: "Sage Canopy",
        alt: "Soft sage green botanical background with stylized leaf silhouette",
        tags: ["nature", "botanical", "sage", "green", "organic", "wellness"],
        c1: "#f2f7f3",
        c2: "#e1efe4",
        c3: "#c9e0ce",
        accent: "#2f6f4e",
        shape: "botanical",
      },
      {
        id: "nb_forest_mist",
        title: "Forest Mist",
        alt: "Deep pine and moss botanical gradient with layered organic arcs",
        tags: ["nature", "botanical", "forest", "dark green", "eco"],
        c1: "#0f241c",
        c2: "#18382c",
        c3: "#265442",
        accent: "#86efac",
        shape: "botanical",
      },
      {
        id: "nb_coastal_tide",
        title: "Coastal Tide",
        alt: "Seafoam and eucalyptus gradient with gentle ocean wave curves",
        tags: ["nature", "coastal", "ocean", "teal", "calm"],
        c1: "#ecfeff",
        c2: "#cffafe",
        c3: "#a5f3fc",
        accent: "#0e7490",
        shape: "waves",
      },
    ],
  },
  {
    id: "warm_terracotta",
    name: "Warm Terracotta",
    description: "Sun-baked clay, apricot, and desert ochre tones with tactile warmth.",
    items: [
      {
        id: "wt_clay_arch",
        title: "Desert Clay",
        alt: "Warm terracotta and sand gradient with sunlit doorway arch",
        tags: ["warm", "terracotta", "clay", "desert", "orange", "earthy"],
        c1: "#fdf3ec",
        c2: "#f8dfd0",
        c3: "#eec3ab",
        accent: "#c2410c",
        shape: "arch",
      },
      {
        id: "wt_sienna_waves",
        title: "Sienna Dunes",
        alt: "Burnt sienna and amber horizon waves",
        tags: ["warm", "terracotta", "sienna", "dunes", "sunset"],
        c1: "#fff7ed",
        c2: "#fed7aa",
        c3: "#fdba74",
        accent: "#9a3412",
        shape: "waves",
      },
      {
        id: "wt_ochre_prism",
        title: "Golden Ochre",
        alt: "Rich honey ochre and clay geometric light study",
        tags: ["warm", "terracotta", "ochre", "gold", "amber"],
        c1: "#fef9ef",
        c2: "#fde6c4",
        c3: "#f6c28b",
        accent: "#b45309",
        shape: "prism",
      },
    ],
  },
  {
    id: "saas_gradients",
    name: "SaaS Gradients",
    description: "Modern luminous mesh gradients for product launches, waitlists, and onboarding.",
    items: [
      {
        id: "sg_indigo_mesh",
        title: "Indigo Aura",
        alt: "Vibrant indigo to sky blue SaaS mesh gradient",
        tags: ["saas", "gradient", "indigo", "blue", "product", "startup"],
        c1: "#1e1b4b",
        c2: "#312e81",
        c3: "#2563eb",
        accent: "#38bdf8",
        shape: "mesh",
      },
      {
        id: "sg_aurora_mint",
        title: "Aurora Mint",
        alt: "Teal and emerald mesh gradient with soft luminous bloom",
        tags: ["saas", "gradient", "aurora", "mint", "emerald", "tech"],
        c1: "#042f2e",
        c2: "#0f766e",
        c3: "#10b981",
        accent: "#a7f3d0",
        shape: "mesh",
      },
      {
        id: "sg_cobalt_wave",
        title: "Cobalt Signal",
        alt: "Crisp electric cobalt gradient with layered light waves",
        tags: ["saas", "gradient", "cobalt", "blue", "modern"],
        c1: "#eff6ff",
        c2: "#dbeafe",
        c3: "#bfdbfe",
        accent: "#2563eb",
        shape: "waves",
      },
    ],
  },
  {
    id: "abstract_geometry",
    name: "Abstract Geometry",
    description: "Bold prisms, rings, and balanced compositions for surveys and brand showcases.",
    items: [
      {
        id: "ag_bauhaus_prism",
        title: "Bauhaus Prism",
        alt: "Constructivist geometric prism composition in slate and coral",
        tags: ["abstract", "geometry", "bauhaus", "prism", "bold", "creative"],
        c1: "#18181b",
        c2: "#27272a",
        c3: "#3f3f46",
        accent: "#f43f5e",
        shape: "prism",
      },
      {
        id: "ag_orbital_slate",
        title: "Orbital Cadence",
        alt: "Clean geometric ring pattern on cool pearl slate background",
        tags: ["abstract", "geometry", "rings", "circles", "minimal"],
        c1: "#f8fafc",
        c2: "#e2e8f0",
        c3: "#cbd5e1",
        accent: "#475569",
        shape: "rings",
      },
      {
        id: "ag_violet_facets",
        title: "Violet Facets",
        alt: "Layered geometric violet and lavender facets",
        tags: ["abstract", "geometry", "violet", "purple", "facets"],
        c1: "#faf5ff",
        c2: "#ede9fe",
        c3: "#ddd6fe",
        accent: "#7c3aed",
        shape: "prism",
      },
    ],
  },
];

export const MEDIA_COLLECTIONS: MediaCollection[] = RAW_COLLECTIONS.map((col) => ({
  id: col.id,
  name: col.name,
  description: col.description,
  items: col.items.map((item) => {
    const uri = gradientArtwork(item);
    return {
      id: item.id,
      title: item.title,
      category: col.id,
      categoryLabel: col.name,
      url: uri,
      thumbnailUrl: uri,
      alt: item.alt,
      tags: item.tags,
      palette: [item.c1, item.c2, item.accent],
      aspectRatio: "16:9",
      source: "curated",
    };
  }),
}));

export async function listMediaCollections(
  deps: Deps,
  orgId: string,
  opts: { q?: string; category?: string } = {},
): Promise<{
  collections: MediaCollection[];
  items: MediaAssetItem[];
  categories: Array<{ id: string; name: string; count: number }>;
  workspaceUploads: MediaAssetItem[];
}> {
  const query = (opts.q ?? "").trim().toLowerCase();
  const categoryFilter = (opts.category ?? "").trim().toLowerCase();

  const uploadRows = await deps.db
    .select({
      id: formUploads.id,
      formId: formUploads.formId,
      name: formUploads.name,
      contentType: formUploads.contentType,
      createdAt: formUploads.createdAt,
    })
    .from(formUploads)
    .where(and(eq(formUploads.orgId, orgId), like(formUploads.contentType, "image/%")))
    .orderBy(desc(formUploads.createdAt))
    .limit(30)
    .all();

  const workspaceUploads: MediaAssetItem[] = uploadRows.map((u) => {
    const url = `/api/forms/${encodeURIComponent(u.formId)}/files/${encodeURIComponent(u.id)}`;
    return {
      id: u.id,
      title: u.name,
      category: "workspace_uploads",
      categoryLabel: "Workspace Uploads",
      url,
      thumbnailUrl: url,
      alt: u.name,
      tags: ["workspace", "upload", u.contentType],
      palette: ["#f8fafc", "#e2e8f0", "#2563eb"],
      aspectRatio: "16:9",
      source: "workspace",
    };
  });

  const allCollections: MediaCollection[] = [
    ...MEDIA_COLLECTIONS,
    ...(workspaceUploads.length > 0
      ? [
          {
            id: "workspace_uploads",
            name: "Workspace Uploads",
            description: "Images previously uploaded in your workspace forms.",
            items: workspaceUploads,
          },
        ]
      : []),
  ];

  const categories = allCollections.map((c) => ({ id: c.id, name: c.name, count: c.items.length }));

  const filteredCollections: MediaCollection[] = [];
  const flatItems: MediaAssetItem[] = [];

  for (const col of allCollections) {
    if (
      categoryFilter &&
      col.id.toLowerCase() !== categoryFilter &&
      col.name.toLowerCase() !== categoryFilter
    ) {
      continue;
    }

    const matchedItems = query
      ? col.items.filter((item) => {
          const hay = `${item.title} ${item.alt} ${item.categoryLabel} ${item.tags.join(" ")}`.toLowerCase();
          return hay.includes(query);
        })
      : col.items;

    if (matchedItems.length > 0) {
      filteredCollections.push({ ...col, items: matchedItems });
      flatItems.push(...matchedItems);
    }
  }

  return {
    collections: filteredCollections,
    items: flatItems,
    categories,
    workspaceUploads,
  };
}
