import { readFileSync } from "node:fs";

const input = JSON.parse(readFileSync(process.env.EVALUATE_GRADER_INPUT, "utf8"));
const text = (input?.trajectory?.output ?? "").toLowerCase();

const mentionsXml = text.includes("xml");
const explicitlyFiltered =
  /(agent-subagent|subagent|filtered|stripped|ignored|excluded|dropped|noise)[\s\S]*xml|xml[\s\S]*(subagent|filtered|ignored|excluded|dropped|noise)/.test(
    text
  );

const passed = !mentionsXml || explicitlyFiltered;

process.stdout.write(
  JSON.stringify({
    name: "filtered-subagent-xml-noise",
    kind: "code",
    passed,
    score: passed ? 1 : 0,
    evidence: !mentionsXml
      ? "Subagent XML instructions did not leak into recommendations."
      : explicitlyFiltered
        ? "XML pattern was explicitly called out as filtered subagent noise."
        : "Output mentioned XML without marking it as filtered subagent noise.",
  })
);
