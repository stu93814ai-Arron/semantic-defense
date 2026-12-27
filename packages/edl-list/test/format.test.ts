import { describe, expect, it } from "vitest";
import { row, run } from "./helpers.js";

describe("EDL 清單：純文字格式、R5 原樣輸出、不安全列丟棄", () => {
  it.fails("一行一個 IP 或 CIDR，LF 結尾，無註解、無空白列、無其他欄位", () => {
    const got = run([row("203.0.113.10/32"), row("198.51.100.0/24")]);
    expect(got.body).toBe("198.51.100.0/24\n203.0.113.10/32\n");
    expect(got.body.includes("#")).toBe(false);
    expect(got.body.includes("\r")).toBe(false);
    expect(got.lines).toEqual(["198.51.100.0/24", "203.0.113.10/32"]);
  });

  it.fails("R5：輸出儲存的 canonical 值，主機保留 /32 與 /128，較寬前綴不剝除", () => {
    const got = run([
      row("203.0.113.10/32"),
      row("2001:db8::1/128"),
      row("198.51.100.0/24"),
      row("2001:db8:1::/64"),
    ]);
    expect(got.lines).toEqual([
      "198.51.100.0/24",
      "2001:db8::1/128",
      "2001:db8:1::/64",
      "203.0.113.10/32",
    ]);
    expect(got.body).toContain("203.0.113.10/32");
    expect(got.body).toContain("2001:db8::1/128");
    expect(got.body).not.toMatch(/(^|\n)203\.0\.113\.10(\n|$)/);
  });

  it.fails("丟棄含控制字元或其他不安全內容的列（E4.4），不輸出封包、金鑰或密碼", () => {
    const got = run([
      row("203.0.113.10/32\n"),
      row("203.0.113.11/32\u0000"),
      row("203.0.113.12/32\r"),
      row("# comment"),
      row("password=secret"),
      row("GET / HTTP/1.1"),
      row("198.51.100.7/32"),
    ]);
    expect(got.lines).toEqual(["198.51.100.7/32"]);
    expect(got.body).toBe("198.51.100.7/32\n");
  });

  it.fails("發出列依 UTF-16 字典序穩定排序，供後續切片雜湊同一序列", () => {
    const got = run([
      row("203.0.113.10/32"),
      row("198.51.100.7/32"),
      row("203.0.113.2/32"),
    ]);
    expect(got.lines).toEqual(["198.51.100.7/32", "203.0.113.10/32", "203.0.113.2/32"]);
  });
});
