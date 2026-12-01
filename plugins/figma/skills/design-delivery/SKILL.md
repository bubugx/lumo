---
name: lumo-design-delivery
description: Design and critique polished editable product screens in Lumo Design, from a visual brief and tokens to a refined core screen, responsive states, and evidence of visual review.
---

# Lumo Design Delivery

Use for product interface design, design systems and visual critique in Lumo. Use Design nodes as the source of truth; browser code is a separate implementation deliverable.

## Establish a direction before expanding pages

Read the current requirement, supplied screenshots, existing components and tokens. State a compact Design Read: artifact, audience, visual language, extension/preserve/overhaul mode, and constraints. Make choices about composition, motion, information density, asset dependence and brand fidelity that are visible in the result. Explain a meaningful tradeoff; labels such as “modern and clean” alone are insufficient. Follow the user's chosen direction; routine design decisions do not require another approval round.

For an existing interface, inspect its actual preview and identify the specific areas where hierarchy, grouping, copy or feedback fails. Match the scope of the fix to what the user asked for. A request to lighten gray surfaces calls for adjusting the existing neutral ramp while preserving distinct surfaces, established corner radii and panel joins. For a new interface, use the main user task to choose the content that should stand out and one detail that belongs to this product.

When Unslop, web-design-engineer or ui-ux-pro-max is available as an enabled skill, read the relevant sections. Apply recommendations that fit the brief, existing components and platform.

Define concrete semantic tokens for canvas/surfaces, primary/secondary text, accents, income/expense and feedback; type roles, spacing rhythm, grid, borders, radii, shadows and control heights. Use an intentional accent and neutral hierarchy instead of coloring every component. Choose fonts actually available to the renderer, including appropriate CJK glyphs. Familiar UI fonts and restrained cards are valid when they serve the brief; novelty is not a reason to reduce readability.

## Refine one real core screen first

Build the main screen at its intended viewport and inspect its actual design_preview image before duplicating it. Give the user an early visible preview and concise design reasoning. Refine the screen's hierarchy, proportions, grouping and density; only then extend its system to the other pages and states. A large number of generated frames is not evidence of quality.

For a data product, distinguish the primary action, main result, supporting numbers and routine records. Match navigation weight to its role; a heavy full-height sidebar can overwhelm a small personal tool. Group transactions for scanning, align amounts with tabular numerals, keep date/category/action baselines consistent, and check that any chart agrees with the displayed sample records. Sample data must be identified as sample data. Avoid redundant cards, decorative badges, default gradients or large empty containers without a content purpose.

Use consistent icon families and stroke/optical weight, actual controls and component states. Do not substitute emoji or arbitrary text glyphs for icons. Missing brand assets should stay explicitly missing; do not invent approvals, claims, logos or testimonials. Keep explanatory and technical copy secondary to the task the user came to perform.

Review spacing, color, icons, copy and type before refining layout, details, imagery and motion. Use the surrounding UI to support the main action or result. Remove duplicate headings, ornamental counters, generic hype and effects that compete with the content. Keep badges that communicate actual states. Use real product content or clearly marked samples. Motion should communicate an event or state change and respect reduced-motion preferences.

## Inspect visual quality, not only geometry

Review actual previews of the core desktop and mobile flow, including realistic long content, empty/error states and a representative dialog. Zoom into text/control details as well as checking the whole composition. Verify:

- Distinct reading entry point and primary/secondary/tertiary hierarchy; navigation, summary and records have a coherent balance.
- Deliberate spacing and aligned edges/baselines; consistent control heights, borders, radii and icon alignment.
- Readable CJK text, suitable line length and wrapping, sufficient contrast, comfortable touch targets and clear feedback.
- Consistent color and component grammar between screens; selected/disabled/error states remain legible.
- Content and numerical/chart relationships are truthful and consistent; responsive changes preserve the main task.

Use the reference's five critique dimensions: direction alignment, visual hierarchy, craft, functionality and consistency. Report concrete node/frame locations, what is wrong, and a correction. Scores may help compare iterations, but self-assigned scores or an empty overflow diagnostic do not prove aesthetic quality. Fix visible problems, render again, and state remaining shortcomings. An independent reviewer should inspect the actual images against the agreed direction rather than accepting the designer's own summary.

## Deliver editable work and traceable evidence

Create/edit via the Design tools with current revision and unique command IDs. Load design_guidance after creating or selecting an authorized project to read this Skill. Re-read after concurrent changes rather than overwriting them. HTML, prose, or flattened screenshots do not replace editable Design nodes.

Deliver project/page/frame IDs, revision, previews, tokens/components, interaction and responsive notes, available exports and the concrete visual revisions made. Mark states that were only designed rather than implemented. Scope local exports and review evidence to separate directories so independent designers/reviewers can work concurrently. Plugin writes and requirement comments are not project-file writes.

## Source and adaptation

Reference: ConardLi/garden-skills, web-design-engineer, SKILL.md Git blob 0934e015adc4edc5afe2ce2c87b1eaf2527d8531; design-calibration, critique-guide and failure-patterns. https://github.com/ConardLi/garden-skills/tree/main/skills/web-design-engineer

The visual audit and refinement passes adapt Unslop by Damir Sokolovsky (@heydamir) for Lumo Design under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). [Unslop source revision](https://github.com/heydamir/unslop/tree/620163eedb3529d9cd23a3994ed8d287d06f760d)

This is a Lumo-specific adaptation of the decision process, not a verbatim installation of the upstream Skill. Its HTML-only medium is replaced by editable Design nodes; tool calls, available fonts, user preferences and existing brand constraints govern the output. Visual preview inspection is part of this requested design-delivery workflow; it does not imply permission to deploy or publish.
