import { describe, expect, it } from "vitest";
import {
  EPISODE_STEP_MARK,
  FACELESS_START_GENRE,
  facelessEpisodeKey,
  markSecondStep,
  onSecondStep,
  parseFacelessEpisode,
  parseFacelessStart,
  stepFromHistory,
  unmarkStep,
} from "@/lib/faceless-draft";
import { CF_START, parseContentFactoryDraft } from "@/lib/content-factory-draft";
import { MAX_IDEA, MAX_SCRIPT } from "@/lib/catalog/faceless";
import { MAX_EPISODES, MAX_PROMPT } from "@/lib/catalog/content-factory";
import { PERSON_SESSION_PREFIXES } from "@/lib/viewer-storage";

describe("Faceless start draft", () => {
  it("reads a typed idea, a genre and a reference back", () => {
    const d = { genre: "history", idea: "Lost cities", reference: "https://youtube.com/@x" };
    expect(parseFacelessStart(d)).toEqual(d);
  });
  it("keeps a picked genre alone", () => {
    expect(parseFacelessStart({ genre: "kids", idea: "", reference: "" })).toEqual({ genre: "kids", idea: "", reference: "" });
  });
  it("is null for junk or nothing beyond the start", () => {
    expect(parseFacelessStart(null)).toBeNull();
    expect(parseFacelessStart("idea")).toBeNull();
    expect(parseFacelessStart([1])).toBeNull();
    expect(parseFacelessStart({ genre: FACELESS_START_GENRE, idea: "  ", reference: "" })).toBeNull();
  });
  it("falls back on an unknown genre and caps the words", () => {
    const d = parseFacelessStart({ genre: "comedy", idea: "x".repeat(MAX_IDEA + 50), reference: 7 })!;
    expect(d.genre).toBe(FACELESS_START_GENRE);
    expect(d.idea).toHaveLength(MAX_IDEA);
    expect(d.reference).toBe("");
  });
});

describe("Faceless episode draft", () => {
  it("is kept per channel, under a key forgotten with the person", () => {
    expect(facelessEpisodeKey("abc")).toContain("abc");
    expect(PERSON_SESSION_PREFIXES.some((p) => facelessEpisodeKey("abc").startsWith(p))).toBe(true);
  });
  it("reads an own topic and a pasted script back", () => {
    expect(parseFacelessEpisode({ own: "Roman roads", scriptMode: "pasted", script: "Line one." })).toEqual({ own: "Roman roads", scriptMode: "pasted", script: "Line one." });
  });
  it("is null when nothing is typed, and checks every field", () => {
    expect(parseFacelessEpisode({ own: " ", scriptMode: "pasted", script: "" })).toBeNull();
    expect(parseFacelessEpisode(undefined)).toBeNull();
    const d = parseFacelessEpisode({ own: "a", scriptMode: "other", script: "y".repeat(MAX_SCRIPT + 1) })!;
    expect(d.scriptMode).toBe("ai");
    expect(d.script).toHaveLength(MAX_SCRIPT);
  });
});

describe("the wizard's second step in the browser's history", () => {
  const router = { __NA: true, __PRIVATE_NEXTJS_INTERNALS_TREE: { tree: 1 } };
  it("marks and unmarks the entry, keeping what the router keeps there", () => {
    const marked = markSecondStep(router);
    expect(marked).toMatchObject(router);
    expect(onSecondStep(marked)).toBe(true);
    expect(onSecondStep(router)).toBe(false);
    expect(onSecondStep(null)).toBe(false);
    const back = unmarkStep(marked);
    expect(back).toEqual(router);
    expect(EPISODE_STEP_MARK in back).toBe(false);
    expect(markSecondStep(null)).toEqual({ [EPISODE_STEP_MARK]: 2 });
  });
  it("Back lands on the first step; Forward on the second only when it can be shown", () => {
    expect(stepFromHistory(router, true)).toBe(1);
    expect(stepFromHistory(markSecondStep(router), true)).toBe(2);
    expect(stepFromHistory(markSecondStep(router), false)).toBe(1);
    expect(stepFromHistory(null, true)).toBe(1);
  });
});

describe("Content Factory draft", () => {
  it("reads what it's about, the length and the episodes back", () => {
    expect(parseContentFactoryDraft({ prompt: "What if the Moon had a city", length: 60, episodes: 3 })).toEqual({ prompt: "What if the Moon had a city", length: 60, episodes: 3 });
  });
  it("keeps a length or an episode count alone", () => {
    expect(parseContentFactoryDraft({ prompt: "", length: 120, episodes: 1 })).toEqual({ prompt: "", length: 120, episodes: 1 });
  });
  it("is null at the start or for junk", () => {
    expect(parseContentFactoryDraft({ prompt: "", ...CF_START })).toBeNull();
    expect(parseContentFactoryDraft(42)).toBeNull();
  });
  it("falls back on lengths and counts it doesn't offer, and caps the words", () => {
    const d = parseContentFactoryDraft({ prompt: "p".repeat(MAX_PROMPT + 9), length: 45, episodes: 99 })!;
    expect(d.prompt).toHaveLength(MAX_PROMPT);
    expect(d.length).toBe(CF_START.length);
    expect(d.episodes).toBe(MAX_EPISODES);
    expect(parseContentFactoryDraft({ prompt: "x", episodes: -2 })!.episodes).toBe(1);
    expect(parseContentFactoryDraft({ prompt: "x", episodes: 2.5 })!.episodes).toBe(1);
  });
});
