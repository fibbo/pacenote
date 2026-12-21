<!-- The button that adds .fit and .zip files, with the file picker it opens. -->
<script lang="ts">
  import { startUpload, sync } from "../sync.svelte";

  let { onChange }: { onChange: () => void } = $props();
  let input: HTMLInputElement;

  function picked() {
    const files = [...(input.files ?? [])];
    input.value = "";
    if (files.length) void startUpload(files, onChange);
  }
</script>

<button
  class="icon-btn"
  type="button"
  disabled={sync.running}
  onclick={() => input.click()}>Add .fit or .zip files</button
>
<input
  bind:this={input}
  type="file"
  multiple
  accept=".fit,.zip,.FIT,.ZIP"
  hidden
  onchange={picked}
/>

<style>
  button:disabled {
    opacity: 0.55;
    cursor: default;
  }
</style>
