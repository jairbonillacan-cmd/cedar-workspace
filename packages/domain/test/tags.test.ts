import { describe, expect, it } from "vitest";
import { TAG_SLUG_MAX_LENGTH, TagSchema, TagSlugSchema, normalizeTagSlug } from "../src/index";

describe("tags domain", () => {
  describe("normalizeTagSlug", () => {
    it("removes Spanish accents, diaeresis, and ñ cleanly", () => {
      expect(normalizeTagSlug("Educación")).toBe("educacion");
      expect(normalizeTagSlug("Trámite Médico")).toBe("tramite-medico");
      expect(normalizeTagSlug("Año Nuevo")).toBe("ano-nuevo");
      expect(normalizeTagSlug("ESPAÑA")).toBe("espana");
      expect(normalizeTagSlug("Pingüino Ágil")).toBe("pinguino-agil");
      expect(normalizeTagSlug("ÁÉÍÓÚ Ü Ñ áéíóú ü ñ")).toBe("aeiou-u-n-aeiou-u-n");
    });

    it("strips symbols, collapses hyphens, and trims leading/trailing hyphens", () => {
      expect(normalizeTagSlug("  Trabajo  ")).toBe("trabajo");
      expect(normalizeTagSlug("Salud & Bienestar!!")).toBe("salud-bienestar");
      expect(normalizeTagSlug("#finanzas_2026/Q4")).toBe("finanzas-2026-q4");
      expect(normalizeTagSlug("---hola---mundo---")).toBe("hola-mundo");
      expect(normalizeTagSlug("C++ / Node.js")).toBe("c-node-js");
      expect(normalizeTagSlug("   ---!!!---   ")).toBe("");
    });

    it("enforces max length of 32 chars and trims trailing hyphens after truncation", () => {
      const longNoHyphens = "a".repeat(45);
      expect(normalizeTagSlug(longNoHyphens)).toBe("a".repeat(TAG_SLUG_MAX_LENGTH));
      expect(normalizeTagSlug(longNoHyphens).length).toBe(32);

      // 31 chars + hyphen at index 31 + suffix: slicing to 32 leaves a trailing '-' that must be trimmed
      const hyphenOnBoundary = `${"a".repeat(31)}-extra`;
      const normalized = normalizeTagSlug(hyphenOnBoundary);
      expect(normalized).toBe("a".repeat(31));
      expect(normalized.endsWith("-")).toBe(false);
      expect(TagSlugSchema.safeParse(normalized).success).toBe(true);
    });

    it("produces slugs accepted by TagSlugSchema for all non-empty results", () => {
      const inputs = [
        "Casa y Jardín",
        "Pago SAT 2026",
        "Cumpleaños mamá",
        "Reunión 1:1 (equipo)",
        "Ideas-Rápidas",
      ];
      for (const raw of inputs) {
        const slug = normalizeTagSlug(raw);
        expect(slug.length).toBeGreaterThan(0);
        expect(TagSlugSchema.safeParse(slug).success).toBe(true);
      }
    });
  });

  describe("TagSchema", () => {
    it("accepts valid tags and rejects unnormalized slugs", () => {
      const valid = TagSchema.parse({
        id: "tag_01",
        userId: "user_01",
        name: "Educación",
        slug: normalizeTagSlug("Educación"),
        usageCount: 7,
        createdAt: "2026-12-06T12:00:00Z",
        updatedAt: "2026-12-06T12:00:00Z",
      });
      expect(valid.slug).toBe("educacion");

      expect(
        TagSchema.safeParse({
          ...valid,
          slug: "Educación",
        }).success,
      ).toBe(false);

      expect(
        TagSchema.safeParse({
          ...valid,
          slug: "-leading-hyphen",
        }).success,
      ).toBe(false);

      expect(
        TagSchema.safeParse({
          ...valid,
          slug: "double--hyphen",
        }).success,
      ).toBe(false);
    });
  });
});
