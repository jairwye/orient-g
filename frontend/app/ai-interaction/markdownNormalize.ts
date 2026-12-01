function convertTsvTables(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.includes("\t") && line.split("\t").length - 1 >= 2) {
      const block: string[][] = [];
      while (i < lines.length) {
        const ln = lines[i];
        if (!ln.includes("\t") || ln.split("\t").length - 1 < 2) break;
        block.push(ln.split("\t").map((c) => c.trim()));
        i += 1;
      }
      if (block.length >= 2) {
        const head = block[0];
        out.push(`| ${head.join(" | ")} |`);
        out.push(`| ${head.map(() => "---").join(" | ")} |`);
        for (const row of block.slice(1)) {
          const cells = [...row, ...Array(Math.max(0, head.length - row.length)).fill("")];
          out.push(`| ${cells.slice(0, head.length).join(" | ")} |`);
        }
        continue;
      }
    }
    if (line.includes("\t")) {
      const cells = line.split("\t").map((c) => c.trim());
      if (cells.length >= 3 && cells[0] && !cells[0].startsWith("|")) {
        out.push(cells[0]);
        const rest = cells.slice(1).join("\t");
        if (rest.split("\t").length >= 2) {
          lines.splice(i + 1, 0, rest);
        }
        i += 1;
        continue;
      }
    }
    out.push(line);
    i += 1;
  }
  return out.join("\n");
}

/**
 * 保护 ISO 日/周次与短 MM-DD，避免 list-glue 把
 * `2026-11-13` → `2026\n- 11-13`，或 `11-10` → `11\n- 10`。
 */
function withProtectedIsoDates(text: string, fn: (t: string) => string): string {
  const slots: string[] = [];
  const parked = (text || "").replace(
    /\b(\d{4}-\d{2}-\d{2}|\d{4}-W\d{1,2}|\d{1,2}-\d{1,2})\b/gi,
    (m) => {
      const i = slots.length;
      slots.push(m);
      return `\u0000ISODATE${i}\u0000`;
    },
  );
  let out = fn(parked);
  out = out.replace(/\u0000ISODATE(\d+)\u0000/g, (_, n) => slots[Number(n)] || "");
  return out;
}

function fixGluedMarkdownLists(text: string): string {
  return withProtectedIsoDates(text, (raw) => {
    let t = raw;
    t = t.replace(/(\*\*[^*]+\*\*)\s*-/g, "$1\n\n-");
    t = t.replace(/([）\)\]」』。.!?；;])\s*-/g, "$1\n\n-");
    t = t.replace(/(\*\*[^*]+\*\*)\s*([📝💻📊🗂️🌐])/g, "$1\n\n$2");
    let prev = "";
    while (prev !== t) {
      prev = t;
      t = t.replace(/(-[^\n-]{4,}?)-(?=[^\n-])/g, "$1\n-");
    }
    return t.replace(/\n{3,}/g, "\n\n");
  });
}

function normalizeMarkdownBulletLines(text: string): string {
  return text
    .split("\n")
    .map((line) => {
      const m = line.match(/^(\s*)-(?!\s)(.+)$/);
      return m ? `${m[1]}- ${m[2].trim()}` : line;
    })
    .join("\n");
}

export function normalizeAssistantMarkdown(text: string): string {
  let t = (text || "").trim();
  if (!t) return "";
  t = normalizeMarkdownBulletLines(fixGluedMarkdownLists(t));
  t = t.replace(/^(根据检索到的[^\n]+。\n?)/, "");
  t = convertTsvTables(t);
  t = t.replace(
    /^(华清\s*\d{4}[-、]\d{4}年销售费用[^\n]+报告)\s*$/gm,
    "## $1",
  );
  t = t.replace(/([\u4e00-\u9fff\d\-%]+报告)\s*(\d+\.)/g, "$1\n\n#### $2");
  // 英文过程开场 + 标题/分项粘连（与后端 hermes_stream_sanitize 对齐）
  t = t.replace(/^Let me first\b[^#\n|]{0,240}?(?=#{1,4}|人员结构对照|\|)/i, "");
  t = t.replace(/^Let me first\b[^\n。.!]{0,200}[。.!]?\s*/i, "");
  t = t.replace(
    /(#{2,4}\s*对比分析)\s*(\d+)[\.、]([\u4e00-\u9fff])/g,
    "$1\n\n$2. $3",
  );
  t = t.replace(
    /(对比分析)\s*(\d+)[\.、]([\u4e00-\u9fff])/g,
    "$1\n\n$2. $3",
  );
  t = t.replace(
    /([。；;！!?])\s*(\d+)[\.、]([\u4e00-\u9fff])/g,
    "$1\n\n$2. $3",
  );
  t = t.replace(
    /(?:^|\n)\s*1\.2\.3\.[^\n]{0,48}(?:分析|对照|如上|如下|三项)[^\n]*/g,
    "\n",
  );
  t = t.replace(
    /([。；;！!?])\s*1\.2\.3\.[^\n]{0,48}(?:分析|对照|如上|如下|三项)[^\n]*/g,
    "$1",
  );
  t = t.replace(/(\|\s*—\s*\|)\s*(#{2,4})/g, "$1\n\n$2");
  t = t.replace(/(\|\s*[^\n|]+\|)\s*(#{2,4}\s*\d+\.)/g, "$1\n\n$2");
  t = t.replace(/(\|[^|\n]+\|)\s*(#{2,4}[^\n|]+)/g, "$1\n\n$2");
  t = t.replace(/\n\|\s*×\s*100\s*%/g, " ×100%");
  t = t.replace(/\|\s*×\s*100\s*%/g, " ×100%");
  t = t.replace(/^结论(?=[^\n#])/m, "## 结论\n\n");
  t = t.replace(/([。；;！!?])(#{2,4})(\S)/g, "$1\n\n$2 $3");
  // 中文/正文后紧贴 ## 标题（汇报复述常见粘连）
  t = t.replace(/([^\n#])(#{2,4}\s*)/g, "$1\n\n$2");
  t = t.replace(/(#{2,4}[^\n]+?)(?=#{2,4}\s*)/g, "$1\n\n");
  // 汇报节标题与正文/下一节粘连：## 问题与风险无**跨期/待办**
  t = t.replace(
    /(#{2,4}\s*(?:本期进展|问题与风险|跨期\/待办|备注|需协助))([^\n#])/g,
    "$1\n\n$2",
  );
  t = t.replace(
    /(无)\s*\*\*(跨期\/待办|本期进展|问题与风险|备注|需协助)\*\*/g,
    "$1\n\n## $2",
  );
  // 仅拆同行「## 本期进展-正文」；禁止 \s 跨行吞掉下一行合法 `- ` 列表符
  t = t.replace(
    /(#{2,4}[ \t]*本期进展)[ \t]*[-—–][ \t]*/g,
    "$1\n\n",
  );
  t = t.replace(/([\u4e00-\u9fff\）\)])(\|)/g, "$1\n\n|");
  t = t.replace(/([。；;！!?])(\d+\.\s+)/g, "$1\n\n$2");
  t = t.replace(/(\|\s*—\s*\|)\s*(结论)/g, "$1\n\n\n### $2");
  t = t.replace(/([。；;！!?])(结论[：:])/g, "$1\n\n\n**$2**");
  t = t.replace(/([。；;！!?])(引用证据)/g, "$1\n\n\n**$2**");
  t = t.replace(/([。；;！!?])(说明[：:])/g, "$1\n\n\n**$2**");
  const lines = t.split("\n").map((line) => {
    if (line.includes("|") && line.includes("||")) {
      return line.replace(/\|\s*\|/g, "|\n|");
    }
    return line;
  });
  t = lines.join("\n").replace(/\n{3,}/g, "\n\n");
  return t.trim();
}
