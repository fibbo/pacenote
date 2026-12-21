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
    -webkit-text-security: disc;
  }
</style>
