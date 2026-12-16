import { render } from "@testing-library/react-native";
import { View } from "react-native";
import { BRAND_LABEL, BrandIcon, BrandTile, normalizeBrand } from "@/components/brand-icons";

describe("Brand SVG icons", () => {
  it("normalizes common provider aliases accurately", () => {
    expect(normalizeBrand("wa")).toBe("whatsapp");
    expect(normalizeBrand("ig")).toBe("instagram");
    expect(normalizeBrand("fb")).toBe("facebook");
    expect(normalizeBrand("x")).toBe("twitter");
    expect(normalizeBrand("google_mail")).toBe("gmail");
    expect(normalizeBrand("office365")).toBe("outlook");
    expect(normalizeBrand(null)).toBe("chat");
  });

  it("renders crisp BrandIcon and BrandTile for every social, chat, and mail provider", async () => {
    const brands = Object.keys(BRAND_LABEL);
    const tree = await render(
      <View>
        {brands.map((b) => (
          <View key={b}>
            <BrandIcon brand={b} size={20} />
            <BrandTile brand={b} size={32} rounded="lg" />
            <BrandTile brand={b} size={28} rounded="full" muted />
          </View>
        ))}
      </View>,
    );
    expect(tree.toJSON()).toBeTruthy();
    await tree.unmount();
  });
});
