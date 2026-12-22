---
id: index
sidebar_position: 1
sidebar_label: 3.14 -> 3.15
title: Migrating to OHIF 3.15 and Cornerstone 6
summary: Entry point for upgrading from OHIF 3.14 to 3.15. The human guide explains what changed and what to decide; the coding-agent guide runs the migration and verifies the result.
---

import GuideCards, { GuideCard } from '@site/src/components/GuideCards';

# Migrating to OHIF 3.15 and Cornerstone 6

Start with the guide for humans, then hand the guide for agents to your coding agent.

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
