<!-- A text field for a key: masked, and kept away from autofill and password managers. -->
<script lang="ts">
  let {
    label,
    placeholder,
    value = $bindable(),
    disabled = false,
  }: {
    label: string;
    placeholder: string;
    value: string;
    disabled?: boolean;
  } = $props();
</script>

<input
  type="text"
  autocomplete="off"
  autocapitalize="off"
  spellcheck="false"
  data-1p-ignore
  data-lpignore="true"
  aria-label={label}
  {placeholder}
  bind:value
  {disabled}
/>

<style>
  input {
    flex: 1;
    min-width: 0;
    height: 32px;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 8px;
    padding: 0 10px;
    -webkit-text-security: disc;
  }
  input:focus-visible {
    outline: 2px solid var(--accent);
    outline-offset: -1px;
  }
</style>
