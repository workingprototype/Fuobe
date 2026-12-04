import { describe, expect, it } from "vitest";
import { editDistance, suggestEmail } from "@/lib/email-typo";

describe("suggestEmail", () => {
  it.each([
    ["name@gmial.com", "name@gmail.com"],
    ["name@gamil.com", "name@gmail.com"],
    ["name@hotmial.com", "name@hotmail.com"],
    ["name@hotmial.con", "name@hotmail.com"],
    ["name@yahoo.co", "name@yahoo.com"],
    ["name@outlok.com", "name@outlook.com"],
    ["name@gmail.con", "name@gmail.com"],
    ["Name.Last@GMAIL.CMO", "Name.Last@gmail.com"],
    ["name@gmailcom", "name@gmail.com"],
    ["name@company.con", "name@company.com"],
    ["name@studio.nte", "name@studio.net"],
  ])("%s -> %s", (typed, fixed) => {
    expect(suggestEmail(typed)).toBe(fixed);
  });

  it.each([
    "name@gmail.com",
    "name@company.io",
    "name@company.co",
    "name@hotmail.it",
    "name@yahoo.co.id",
    "name@yahoo.ca",
    "name@outlook.es",
    "name@foxmail.com",
    "name@email.com",
    "name@mail.ru",
    "name@aim.com",
    "name@x.toString",
    "name@x.constructor",
    "no-at-sign",
    "@gmial.com",
    "name@",
    "",
  ])("%s -> null", (typed) => {
    expect(suggestEmail(typed)).toBeNull();
  });
});

describe("editDistance", () => {
  it("counts a swap of neighbours as one edit", () => {
    expect(editDistance("gmial", "gmail")).toBe(1);
    expect(editDistance("abc", "abc")).toBe(0);
    expect(editDistance("", "abc")).toBe(3);
  });
});
