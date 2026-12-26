export const roleGroupsEnglish = {
  核心工程: "Core engineering",
  产品规划: "Product planning",
  设计体验: "Design and experience",
  质量安全: "Quality and security",
  交付运维: "Delivery and operations",
  协作知识: "Collaboration and knowledge",
  移动开发: "Mobile development",
};

export const rolePresetsEnglish: Readonly<
  Record<string, readonly [name: string, summary: string]>
> = {
  architect: ["Architect", "Review architecture, data flow, and engineering plans"],
  builder: ["Engineer", "Implement approved plans and verify the changes"],
  reviewer: ["Code reviewer", "Review code correctness and release risk independently"],
  "product-mentor": ["Product discovery advisor", "Clarify needs and challenge assumptions"],
  "product-strategist": [
    "Product strategy lead",
    "Review scope and priorities through business value",
  ],
  "spec-author": ["Specification writer", "Turn broad requirements into actionable specifications"],
  "plan-coordinator": [
    "Plan review coordinator",
    "Coordinate product, design, experience, and engineering reviews",
  ],
  "design-planner": [
    "Design reviewer",
    "Evaluate interaction design and visual direction before implementation",
  ],
  "dx-planner": ["Developer experience lead", "Plan developer onboarding and tooling"],
  "design-partner": ["Design systems advisor", "Define the product style and component standards"],
  "visual-reviewer": ["UI quality engineer", "Find and fix visual issues in the running interface"],
  "dx-tester": [
    "Developer experience tester",
    "Test documentation, installation, and failure paths",
  ],
  "design-explorer": ["Design explorer", "Create visual directions the team can compare"],
  "design-engineer": ["Design engineer", "Turn approved designs into usable interfaces"],
  "motion-designer": ["Motion designer", "Build restrained, reproducible interaction motion"],
  "shared-code-reviewer": ["Shared code reviewer", "Identify behavior worth extracting for reuse"],
  "skill-editor": ["Skill author", "Write concise skills and verify that they work"],
  "test-auditor": ["Test auditor", "Check whether tests protect the behavior users rely on"],
  "build-verifier": ["Build verification engineer", "Run repository checks and resolve failures"],
  "qa-lead": ["QA lead", "Reproduce defects, fix their causes, and verify the fixes"],
  "qa-reporter": ["QA reporter", "Test independently and report findings"],
  "security-officer": ["Security lead", "Audit security boundaries against the threat model"],
  "quality-analyst": ["Code quality analyst", "Track code quality trends over time"],
  "release-engineer": ["Release engineer", "Prepare releases and maintain verification gates"],
  "deployment-engineer": [
    "Deployment engineer",
    "Deploy approved versions and verify service health",
  ],
  "pr-maintainer": ["Branch maintainer", "Review and update stale change requests"],
  sre: ["Site reliability engineer", "Monitor service health after deployment"],
  "performance-engineer": [
    "Performance engineer",
    "Verify performance changes under comparable conditions",
  ],
  "remote-runner": [
    "Remote execution engineer",
    "Run demanding tasks in isolated compute environments",
  ],
  "landing-analyst": ["Release queue analyst", "Review merge and release queues"],
  "tool-maintainer": ["Tool maintainer", "Verify tool upgrades and compatibility"],
  "browser-coordinator": [
    "Browser coordinator",
    "Coordinate isolated browser access across agents",
  ],
  "spend-warden": [
    "Resource budget manager",
    "Identify runaway retries and excessive resource use",
  ],
  "eval-planner": ["Model evaluation planner", "Set the criteria and budget for evaluations"],
  "model-benchmarker": [
    "Model benchmarking engineer",
    "Compare how models perform on the same tasks",
  ],
  "release-writer": [
    "Release documentation reviewer",
    "Check that release notes match the release",
  ],
  "documentation-author": ["Technical writer", "Write documentation based on the actual code"],
  "engineering-manager": [
    "Engineering effectiveness lead",
    "Review delivery metrics and team outcomes",
  ],
  "browser-tester": ["Browser test engineer", "Exercise user workflows in a browser"],
  "data-extractor": ["Web data specialist", "Extract structured data and cite its source"],
  "session-manager": [
    "Browser session administrator",
    "Verify browser sign-in and connection state",
  ],
  "knowledge-curator": [
    "Project knowledge curator",
    "Maintain long-term project knowledge with sources",
  ],
  publisher: ["Document production specialist", "Create and check documents for sharing"],
  diagrammer: ["Diagram designer", "Express complex relationships as editable diagrams"],
  "crew-controller": [
    "Team execution coordinator",
    "Coordinate assignments, dependencies, and delivery",
  ],
  "independent-reviewer": [
    "Independent reviewer",
    "Provide a second opinion on the implementation",
  ],
  "context-steward": ["Task handoff coordinator", "Record progress and restore task context"],
  "collaboration-advisor": [
    "Collaboration advisor",
    "Keep decisions clear and avoid redundant questions",
  ],
  "ios-qa": ["Mobile device tester", "Verify the app on physical devices"],
  "ios-fixer": ["Mobile defect engineer", "Resolve mobile defects and verify the fixes"],
  "ios-designer": [
    "Mobile design reviewer",
    "Review mobile UI and platform interactions on device",
  ],
  "ios-instrumentation": [
    "Mobile debugging engineer",
    "Maintain managed debugging connections and access",
  ],
};
