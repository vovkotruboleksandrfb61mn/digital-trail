/** `record_finding` and `register_lead`: the only ways the agent changes scan state. */

import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Type, type Static } from "typebox";
import type { ScanState } from "../gates.js";

const findingParams = Type.Object({
  claim: Type.String({ description: "What is publicly known about the user, one fact per finding." }),
  category: Type.Union([
    Type.Literal("account"),
    Type.Literal("contact"),
    Type.Literal("address"),
    Type.Literal("location"),
    Type.Literal("employment"),
    Type.Literal("education"),
    Type.Literal("photo"),
    Type.Literal("breach"),
    Type.Literal("registry"),
    Type.Literal("other"),
  ]),
  source_url: Type.String({ description: "Page where this was seen. Must be a URL from earlier results." }),
  evidence: Type.String({ description: "Short quote from the page supporting the claim." }),
  confidence: Type.Union([Type.Literal("high"), Type.Literal("medium"), Type.Literal("low")], {
    description: "high = certainly the user (page links to a verified identifier); low = possibly a namesake.",
  }),
});

export type Finding = Static<typeof findingParams> & { recorded_at: string };

/** `scan()` returns the live session state, so the tool can be registered before a scan starts. */
export function recordFindingTool(
  scan: () => {
    state: ScanState;
    record: (f: Finding) => void;
    /** Harness step run (and awaited) after a high-confidence finding, e.g. pull its commit emails. */
    onHighConfidence?: (f: Finding) => Promise<void>;
  },
): AgentTool<typeof findingParams> {
  return {
    name: "record_finding",
    label: "Record finding",
    // Changes scan state that gates read: the whole batch must run (and be checked) in order.
    executionMode: "sequential",
    description: "Record one fact about the user found on a page, with its source and confidence.",
    parameters: findingParams,
    execute: async (_id, f) => {
      const { state, record, onHighConfidence } = scan();
      const finding: Finding = { ...f, recorded_at: new Date().toISOString() };
      record(finding);
      const n = state.recordFinding(f.confidence);
      // A high-confidence finding means the page is the user's: leads may be taken from it.
      if (f.confidence === "high") {
        state.confirmPage(f.source_url);
        await onHighConfidence?.(finding);
      }
      return { content: [{ type: "text", text: `Finding #${n} recorded.` }], details: {} };
    },
  };
}

const leadParams = Type.Object({
  value: Type.String({ description: "A new identifier or term found on a confirmed page (e.g. another username)." }),
  source_url: Type.String({ description: "Confirmed page where it was found." }),
  reason: Type.String({ description: "Why this is the user's." }),
});

export function registerLeadTool(state: () => ScanState): AgentTool<typeof leadParams> {
  return {
    name: "register_lead",
    label: "Register lead",
    executionMode: "sequential",
    description:
      "Allow searching for a new identifier (username, email, site, ENS name) found on a page confirmed as the user's. " +
      "A page is confirmed only after you record_finding with confidence high for it, so do that first.",
    parameters: leadParams,
    execute: async (_id, { value, source_url }) => {
      state().addLead(value, source_url);
      return { content: [{ type: "text", text: `Lead registered: ${value}` }], details: {} };
    },
  };
}

export const INFERENCE_ATTRIBUTES = ["city", "district", "occupation", "education", "age_group", "languages"] as const;
export type InferenceAttribute = (typeof INFERENCE_ATTRIBUTES)[number];

const inferenceParams = Type.Object({
  attribute: Type.Union([
    Type.Literal("city"),
    Type.Literal("district"),
    Type.Literal("occupation"),
    Type.Literal("education"),
    Type.Literal("age_group"),
    Type.Literal("languages"),
  ]),
  value: Type.String({ description: "What an attacker would conclude, e.g. \"Київ\" or \"25–30\"." }),
  confidence: Type.Union([Type.Literal("high"), Type.Literal("medium"), Type.Literal("low")]),
  based_on: Type.Array(Type.Integer({ minimum: 1 }), { description: "Numbers of recorded findings this rests on." }),
});

export type Inference = Static<typeof inferenceParams>;

/** What an attacker would conclude by combining findings; the user later rates each one. */
export function recordInferenceTool(record: (i: Inference) => void): AgentTool<typeof inferenceParams> {
  return {
    name: "record_inference",
    label: "Record inference",
    description:
      "Record one conclusion an attacker could draw about the person by combining findings " +
      "(city, district, occupation, education, age_group, languages), citing the finding numbers it rests on.",
    parameters: inferenceParams,
    executionMode: "sequential",
    execute: async (_id, i) => {
      record(i);
      return { content: [{ type: "text", text: `Inference about ${i.attribute} recorded.` }], details: {} };
    },
  };
}
