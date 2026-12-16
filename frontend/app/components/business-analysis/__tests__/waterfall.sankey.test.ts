import {
  applySubjectSankeyTailOrder,
  buildSubjectSankey,
  presentSubjectSankeyColumns,
  subjectSankeyAnchorXMap,
  SUBJECT_SANKEY_ANCHOR_SPAN,
  SUBJECT_SANKEY_SIDE_SPAN,
  type WaterfallItem,
} from "../waterfall";

function item(
  key: string,
  label: string,
  value: number,
  kind: WaterfallItem["kind"],
  displayValue?: number
): WaterfallItem {
  return {
    key,
    label,
    value,
    displayValue: displayValue ?? value,
    kind,
  };
}

describe("buildSubjectSankey (original mapping)", () => {
  it("maps flow → channelFee / income → expenses → netProfit", () => {
    const items: WaterfallItem[] = [
      item("flow", "流水", 500, "start"),
      item("channelFee", "渠道费", -50, "delta", 50),
      item("income", "收入", 450, "subtotal"),
      item("cost", "营业成本", -100, "delta", 100),
      item("salesExpense", "销售费用", -80, "delta", 80),
      item("adminExpense", "管理费用", -60, "delta", 60),
      item("rdExpense", "研发费用", -40, "delta", 40),
      item("financeExpense", "财务费用", -20, "delta", 20),
      item("otherPL", "其他损益", 30, "delta", 30),
      item("tax", "税费", -50, "delta", 50),
      item("netProfit", "净利润", 130, "total"),
    ];

    const data = buildSubjectSankey(items);
    const keys = data.nodes.map((n) => n.key);

    expect(keys).toContain("flow");
    expect(keys).toContain("channelFee");
    expect(keys).toContain("income");
    expect(keys).toContain("netProfit");
    expect(keys).not.toContain("flowGap");
    expect(keys).not.toContain("_channelFeeTail");
    expect(keys).not.toContain("incomeResidual");

    const link = (s: string, t: string) =>
      data.links.find((l) => data.nodes[l.source]?.key === s && data.nodes[l.target]?.key === t);

    expect(link("flow", "channelFee")?.value).toBe(50);
    expect(link("flow", "income")?.value).toBe(450);
    expect(link("income", "cost")?.value).toBe(100);
    expect(link("otherPL", "netProfit")?.value).toBe(30);
    // 净利润 130 − 正向其他 30 = 100 从收入侧汇入
    expect(link("income", "netProfit")?.value).toBe(100);
  });

  it("always draws flow even when magnitudes differ sharply", () => {
    const items: WaterfallItem[] = [
      item("flow", "流水", 15862.2, "start"),
      item("channelFee", "渠道费", -987.52, "delta", 987.52),
      item("income", "收入", 50.46, "subtotal"),
      item("cost", "营业成本", -57.55, "delta", 57.55),
      item("salesExpense", "销售费用", -52.69, "delta", 52.69),
      item("adminExpense", "管理费用", -53.99, "delta", 53.99),
      item("rdExpense", "研发费用", -57.22, "delta", 57.22),
      item("financeExpense", "财务费用", -40, "delta", 40),
      item("otherPL", "其他损益", 141.72, "delta", 141.72),
      item("tax", "税费", -105.31, "delta", 105.31),
      item("netProfit", "净利润", -174.58, "total", -174.58),
    ];

    const data = buildSubjectSankey(items);
    expect(data.nodes.find((n) => n.key === "flow")).toBeTruthy();
    expect(data.nodes.find((n) => n.key === "channelFee")).toBeTruthy();
    expect(data.nodes.find((n) => n.key === "flowGap")).toBeFalsy();

    const flowToIncome = data.links.find(
      (l) => data.nodes[l.source]?.key === "flow" && data.nodes[l.target]?.key === "income"
    );
    expect(flowToIncome?.value).toBe(50.46);

    const feeFromFlow = data.links.find(
      (l) => data.nodes[l.source]?.key === "flow" && data.nodes[l.target]?.key === "channelFee"
    );
    expect(feeFromFlow?.value).toBe(987.52);

    // 原始语义：|净利润|−正向其他 → 收入侧；不做亏损贴补反向边 / 不藏流水
    const netFromIncome = data.links.find(
      (l) => data.nodes[l.source]?.key === "income" && data.nodes[l.target]?.key === "netProfit"
    );
    expect(netFromIncome?.value).toBeCloseTo(174.58 - 141.72, 5);
    const otherToNet = data.links.find(
      (l) => data.nodes[l.source]?.key === "otherPL" && data.nodes[l.target]?.key === "netProfit"
    );
    expect(otherToNet?.value).toBe(141.72);
  });

  it("routes negative otherPL from income", () => {
    const items: WaterfallItem[] = [
      item("flow", "流水", 200, "start"),
      item("channelFee", "渠道费", -20, "delta", 20),
      item("income", "收入", 180, "subtotal"),
      item("cost", "营业成本", -50, "delta", 50),
      item("otherPL", "其他损益", -10, "delta", 10),
      item("netProfit", "净利润", 120, "total"),
    ];

    const data = buildSubjectSankey(items);
    const otherFromIncome = data.links.find(
      (l) => data.nodes[l.source]?.key === "income" && data.nodes[l.target]?.key === "otherPL"
    );
    expect(otherFromIncome?.value).toBe(10);
    expect(
      data.links.find(
        (l) => data.nodes[l.source]?.key === "otherPL" && data.nodes[l.target]?.key === "netProfit"
      )
    ).toBeUndefined();
  });

  it("keeps waterfall displayValue on nodes for labels", () => {
    const items: WaterfallItem[] = [
      item("flow", "流水", 200, "start"),
      item("channelFee", "渠道费", -20, "delta", 20),
      item("income", "收入", 180, "subtotal"),
      item("cost", "营业成本", -50, "delta", 50),
      item("netProfit", "净利润", 130, "total"),
    ];
    const data = buildSubjectSankey(items);
    expect(data.nodes.find((n) => n.key === "channelFee")?.displayValue).toBe(20);
    expect(data.nodes.find((n) => n.key === "cost")?.displayValue).toBe(50);
  });

  it("orders present columns L→R and skips missing keys", () => {
    const columns = presentSubjectSankeyColumns([
      { key: "cost" },
      { key: "channelFee" },
      { key: "tax" },
      { key: "otherPL" },
      { key: "flow" },
      { key: "income" },
      { key: "netProfit" },
    ]);
    expect(columns).toEqual([
      "flow",
      "otherPL",
      "income",
      "netProfit",
      "tax",
      "channelFee",
      "cost",
    ]);
    expect(columns.indexOf("income")).toBeLessThan(columns.indexOf("netProfit"));
  });

  it("anchors income+netProfit near midX and spreads sides across full width", () => {
    const columns = [
      "flow",
      "otherPL",
      "income",
      "netProfit",
      "tax",
      "channelFee",
      "cost",
    ] as const;
    const contentWidth = 800;
    const nodeWidth = 14;
    const leftMargin = 28;
    const padX = 8;
    const minLeft = leftMargin + padX;
    const maxLeft = leftMargin + contentWidth - padX - nodeWidth;
    const xMap = subjectSankeyAnchorXMap(columns, contentWidth, nodeWidth, leftMargin, {
      padX,
      anchorSpan: SUBJECT_SANKEY_ANCHOR_SPAN,
    });

    const incomeX = xMap.get("income")!;
    const netX = xMap.get("netProfit")!;
    const midX = leftMargin + contentWidth / 2;
    const anchorMid = (incomeX + netX + nodeWidth) / 2;
    expect(anchorMid).toBeCloseTo(midX, 5);
    expect(incomeX).toBeLessThan(netX);
    expect(netX - incomeX).toBeCloseTo(SUBJECT_SANKEY_ANCHOR_SPAN, 5);

    // 相对左右序
    const order = ["flow", "otherPL", "income", "netProfit", "tax", "channelFee", "cost"];
    for (let i = 1; i < order.length; i++) {
      expect(xMap.get(order[i]!)!).toBeGreaterThan(xMap.get(order[i - 1]!)!);
    }

    // 左缘贴流水、右缘贴营业成本；侧翼均匀拉开（明显大于旧固定 SIDE_SPAN）
    expect(xMap.get("flow")!).toBeCloseTo(minLeft, 5);
    expect(xMap.get("cost")!).toBeCloseTo(maxLeft, 5);
    const leftStep = (incomeX - minLeft) / 2;
    const rightStep = (maxLeft - netX) / 3;
    expect(leftStep).toBeGreaterThan(SUBJECT_SANKEY_SIDE_SPAN);
    expect(rightStep).toBeGreaterThan(SUBJECT_SANKEY_SIDE_SPAN);
    expect(xMap.get("otherPL")! - xMap.get("flow")!).toBeCloseTo(leftStep, 5);
    expect(incomeX - xMap.get("otherPL")!).toBeCloseTo(leftStep, 5);
    expect(xMap.get("tax")! - netX).toBeCloseTo(rightStep, 5);
    expect(xMap.get("channelFee")! - xMap.get("tax")!).toBeCloseTo(rightStep, 5);
    expect(xMap.get("cost")! - xMap.get("channelFee")!).toBeCloseTo(rightStep, 5);
  });
});

describe("applySubjectSankeyTailOrder", () => {
  it("税费/财务费用/渠道费/净利润占用原 4 个列位并按此顺序左→右，其它列不动", () => {
    const cols = ["flow", "income", "netProfit", "tax", "channelFee", "financeExpense", "cost"];
    const xMap = subjectSankeyAnchorXMap(cols, 1000, 32, 36);
    const before = new Map(xMap);
    const slots = ["netProfit", "tax", "channelFee", "financeExpense"]
      .map((k) => before.get(k)!)
      .sort((a, b) => a - b);
    applySubjectSankeyTailOrder(xMap);
    expect(xMap.get("tax")).toBeCloseTo(slots[0], 5);
    expect(xMap.get("financeExpense")).toBeCloseTo(slots[1], 5);
    expect(xMap.get("channelFee")).toBeCloseTo(slots[2], 5);
    expect(xMap.get("netProfit")).toBeCloseTo(slots[3], 5);
    for (const k of ["flow", "income", "cost"]) expect(xMap.get(k)).toBe(before.get(k));
  });

  it("部分尾部节点缺失时只在现有列位内重排，不写入 undefined", () => {
    const xMap = new Map<string, number>([["flow", 0], ["netProfit", 100], ["tax", 300], ["cost", 400]]);
    applySubjectSankeyTailOrder(xMap);
    expect(xMap.get("tax")).toBe(100);
    expect(xMap.get("netProfit")).toBe(300);
    expect(xMap.has("channelFee")).toBe(false);
    expect(xMap.has("financeExpense")).toBe(false);
    expect(xMap.get("cost")).toBe(400);
  });
});
