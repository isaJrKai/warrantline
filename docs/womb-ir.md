# Womb IR 0.1 — language-neutral child contracts

Womb IR is a declarative boundary between Mother's governance and a child's implementation language. It is not a programming language or executable bytecode. The same contract can describe a Python, TypeScript, Rust, Go or other implementation.

## Contract shape

A contract identifies the child, its version, purpose, implementation language and repository-relative entrypoint. It defines JSON input/output interfaces and three assertion groups:

- \`requires\`: assertions over the input document.
- \`ensures\`: assertions over the output document.
- \`invariants\`: assertions evaluated against both input and output.

Supported assertion operators are \`exists\`, \`equals\`, \`type\`, \`min\`, \`max\`, \`non_empty\` and \`one_of\`. Paths support object members and numeric array indexes. Property traversal is own-property-only and denies prototype-related names. The checker does not use eval, load child code or execute arbitrary expressions.

Example:

\`\`\`json
{
  "ir_version": "womb-ir/0.1",
  "contract_id": "scratch-transform",
  "version": "0.1.0",
  "child_id": "CH-0001",
  "name": "Scratch transform",
  "purpose": "Check a deterministic integer transform at its JSON boundary.",
  "implementation": { "language": "python", "entrypoint": "scratch.py" },
  "interface": {
    "input": { "media_type": "application/json" },
    "output": { "media_type": "application/json" }
  },
  "contracts": {
    "requires": [{ "id": "input-integer", "path": "x", "op": "type", "expected": "integer" }],
    "ensures": [{ "id": "output-integer", "path": "result", "op": "type", "expected": "integer" }],
    "invariants": []
  },
  "resource_budget": { "cpu_ms": 5000, "memory_mb": 256, "network": "none" }
}
\`\`\`

## CLI workflow

\`\`\`bash
wrrntline womb contract check .womb/contracts/scratch.json
wrrntline womb contract register CH-0001 .womb/contracts/scratch.json
wrrntline womb verify CH-0001 --contract scratch-transform --input evidence/input.json --output evidence/output.json
wrrntline doctor
\`\`\`

A child must be registered and active. Registration appends the contract path, version, contract SHA-256, implementation language, entrypoint and entrypoint SHA-256 to the append-only Warrantline ledger. A verification attempt rechecks both immutable hashes, evaluates the assertions, and appends the input/output hashes, checker version, verdict and failed rule IDs. Failed checks are recorded, not hidden. Reusing the same contract ID/version is rejected; create a new version and preserve the previous contract file instead of editing a registered one.

\`doctor\` validates the event sequence and checks that registered contract and entrypoint files still match their ledger hashes. This makes file edits, removals and path substitutions visible.

## Guarantee boundary

This first release performs **declarative JSON I/O contract checking** on supplied input and output artifacts. It does not launch the child, intercept execution, enforce resource budgets, prove arbitrary program semantics or provide a formal proof. The resource budget is descriptive metadata until a separately verified sandbox runner enforces it. The entrypoint hash binds a source file snapshot but does not prove that file generated the supplied output. A future execution adapter must run in Warrantline's isolated execution boundary and bind process logs, environment, inputs, outputs and exit status to the same trace.

The verification philosophy borrows the idea of explicit contracts and traceable compiler artifacts. It is an independent Warrantline implementation, not a dependency on Rattle and not a claim that these runtime checks are formal proofs.
