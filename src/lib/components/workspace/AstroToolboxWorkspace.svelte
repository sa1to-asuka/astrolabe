<script lang="ts">
  import PlanetariumView from '$lib/components/workspace/PlanetariumView.svelte';
  import type { ImageAsset } from '$lib/types';

  let {
    activeAsset = null,
    assets = []
  }: {
    activeAsset?: ImageAsset | null;
    assets?: ImageAsset[];
  } = $props();
</script>

<main class="toolbox-workspace">
  <PlanetariumView {activeAsset} {assets} />
</main>
