---
id: index
sidebar_position: 1
sidebar_label: 3.14 -> 3.15
title: Migrating to OHIF 3.15 and Cornerstone 6
summary: Entry point for upgrading from OHIF 3.14 to 3.15. The human guide explains what changed and what to decide; the coding-agent guide runs the migration and verifies the result.
---

import GuideCards, { GuideCard } from '@site/src/components/GuideCards';

# Migrating to OHIF 3.15 and Cornerstone 6

OHIF 3.15 moves image rendering onto Cornerstone 6. Acquired slices, MPR, and
fusion now share a single **planar** viewport, and imported SEG, RTSTRUCT, and
measurement SR objects open read-only on top of their referenced images instead
of interrupting users with a hydration prompt.

If you maintain custom modes, extensions, or data sources built for 3.14, you
will need to update them before upgrading.

<GuideCards>
<GuideCard icon="humans">

**For humans**

Understand what changes for users and developers, compare the 3.14 and 3.15
service APIs, and settle workflow decisions before touching code.

[Read the guide →](./for-humans/index.md)

</GuideCard>
<GuideCard icon="agents">

**For agents**

Capture a 3.14 baseline, preview and run the codemods, resolve the remaining
API changes, and verify the upgraded viewer.

[Run the migration →](./for-agents/index.md)

</GuideCard>
</GuideCards>

Work through the decisions in the human guide before handing the upgrade to a
coding agent—the agent guide will ask for your answers up front. Coding agents
can also read their guide as
[plain Markdown](pathname:///llm/migration-guide/3p14-to-3p15/for-agents/index.md).

## Find your starting point

| You maintain | What to expect | Start with |
| --- | --- | --- |
| A deployment of the built-in modes | A few renamed settings, plus a new read-only review workflow to introduce to your users | [Site configuration](./for-agents/1-packages-and-config.md#site-configuration), then [Review, load and save](./for-humans/3-review-and-save.md) |
| A custom mode or hanging protocol | Updated module IDs, one viewport type for images, and much less cleanup boilerplate | [Modes and protocols](./for-agents/3-modes-and-protocols.md) |
| An extension or runtime plugin | A rebuild against Cornerstone 6, plus updates to handlers, viewports, and findings | [Which services changed and why](./for-humans/5-services.md), then [Run the migration](./for-agents/index.md) |
| A custom data source | Whole-instance DICOM retrieval, confirmed stores, and an updated merge contract | [Data sources](./for-agents/4-display-sets-and-sources.md#update-a-custom-data-source) |
| A fork of the viewer | All of the above, plus pinned packages and SDK verification checks | [Packages and configuration](./for-agents/1-packages-and-config.md) |

Upgrading from a release earlier than 3.14? Work through the
[earlier migration guides](../index.md) first. Plugins originally scaffolded
with the old OHIF CLI also need the [packaging updates](../cli-era-extensions.md).

## Find a topic

| Topic | Page |
| --- | --- |
| <a id="rebuild-extensions-and-modes"></a>Rebuild extensions and modes | [Packages and configuration](./for-agents/1-packages-and-config.md#update-the-packages) |
| <a id="build-and-verify-a-host"></a>Build and verify a host | [Packages and configuration](./for-agents/1-packages-and-config.md#build-and-check-a-host) |
| <a id="site-configuration"></a>Site configuration | [Packages and configuration](./for-agents/1-packages-and-config.md#site-configuration) |
| <a id="move-image-panes-to-the-shared-host"></a>Move image panes to the shared host | [Modes and protocols](./for-agents/3-modes-and-protocols.md#point-image-panes-at-the-cornerstone-host) |
| <a id="read-and-order-image-instances"></a>Read and order image instances | [Display sets and data sources](./for-agents/4-display-sets-and-sources.md#read-and-order-the-instances) |
| <a id="extend-display-sets-made-by-the-splitter"></a>Extend display sets made by the splitter | [Display sets and data sources](./for-agents/4-display-sets-and-sources.md#replace-getdisplaysetsfromseries) |
| <a id="identity-and-lifetime"></a>Identity and lifetime | [Display sets and data sources](./for-agents/4-display-sets-and-sources.md#identity-and-lifetime) |
| <a id="merge-series-from-several-sources"></a>Merge series from several sources | [Display sets and data sources](./for-agents/4-display-sets-and-sources.md#update-a-custom-data-source) |
| <a id="retrieve-a-complete-dicom-instance"></a>Retrieve a complete DICOM instance | [Display sets and data sources](./for-agents/4-display-sets-and-sources.md#update-a-custom-data-source) |
| <a id="describe-what-changed"></a>Describe what changed in a display set | [Display sets and data sources](./for-agents/4-display-sets-and-sources.md#say-what-changed) |
| <a id="assign-panes-and-observe-the-result"></a>Assign panes and observe the result | [Panes and findings](./for-agents/5-panes-and-findings.md#open-and-assign-panes) |
| <a id="mode-and-provider-cleanup"></a>Mode and provider cleanup | [Modes and protocols](./for-agents/3-modes-and-protocols.md#drop-the-cleanup-that-services-now-do) |
| <a id="review-edit-and-save"></a>Review, edit and save | [Review, load and save](./for-humans/3-review-and-save.md) and [Panes and findings](./for-agents/5-panes-and-findings.md#edit-and-save-an-import) |
| <a id="scope-and-native-records"></a>Scope and native records | [Panes and findings](./for-agents/5-panes-and-findings.md#ask-the-pane-before-an-edit) |
| <a id="measurements-and-segmentations"></a>Measurements and segmentations | [Panes and findings](./for-agents/5-panes-and-findings.md#read-measurements-from-their-source) |
| <a id="review-imported-data-before-switching-a-writing-workflow"></a>Test a writing workflow | [Review, load and save](./for-humans/3-review-and-save.md#test-on-copies-of-real-studies) |
| <a id="tools-playback-and-quantitative-workflows"></a>Tools, playback and quantitative workflows | [PET, 4D and playback](./for-humans/4-pet-4d-and-playback.md) |
| <a id="upgrade-checks"></a>Upgrade checks | [Check and report](./for-agents/6-check-and-report.md) |
| Any 3.14 name | [3.14 API map](./for-agents/2-api-map.md) |
