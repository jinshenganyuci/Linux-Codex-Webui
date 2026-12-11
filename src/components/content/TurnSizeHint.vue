<template>
  <p v-if="isSizeError" class="turn-size-hint">{{ t('Try fewer or smaller attachments. If even a short text fails only in this chat, start a new chat with a short summary and only the images you need. The original chat is kept.') }}</p>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useUiLanguage } from '../../composables/useUiLanguage'
const props = defineProps<{ error: string }>()
const { t } = useUiLanguage()
const isSizeError = computed(() => /\b(?:request entity|payload|content|request body) too large\b|\b(?:http(?:\/\d+(?:\.\d+)?)?|status(?: code)?)\s*[:=]?\s+413\b|^413\b/i.test(props.error))
</script>

<style scoped>
.turn-size-hint { margin: 0.4em 0 0; white-space: normal; }
</style>
