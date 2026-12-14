<script lang="ts">
  import { ShieldCheck, FileImage } from '@lucide/svelte';
  import type { ImageAsset } from '$lib/types';
  let {asset,status,solved}:{asset:ImageAsset|null;status:string;solved:boolean}=$props();
</script>
<div class="canvas-status" role="status">
  <span><i class:ready={solved}></i>{status}</span>
  <span class="image-status">{#if asset}<FileImage size={15}/>{asset.width.toLocaleString()} × {asset.height.toLocaleString()} px<span class="dot-sep">·</span>{/if}<ShieldCheck size={15}/><span>本地离线</span></span>
</div>
