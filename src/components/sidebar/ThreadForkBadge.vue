<template>
  <span class="thread-fork-badge" :title="t('Fork of {id}', { id: parentId })">{{ t('Fork') }}</span>
</template>

<script setup lang="ts">
import { useUiLanguage } from '../../composables/useUiLanguage'
defineProps<{ parentId: string }>()
const { t } = useUiLanguage()
</script>

<style scoped>
.thread-fork-badge {
  flex: none;
  padding: 1px 5px;
  border-radius: 5px;
  background: var(--mac-accent-soft);
  color: var(--mac-text);
  font-size: 11px;
  font-weight: 500;
}
</style>
