<template>
  <form class="thread-composer" @submit.prevent="onSubmit(isTurnInProgress ? activeInProgressMode : 'steer')">
    <p v-if="dictationErrorText" class="thread-composer-dictation-error">
      {{ dictationErrorText }}
    </p>
    <div v-if="attachmentFeedbackText || attachmentProblem" class="thread-composer-upload-feedback" role="status" aria-live="polite">
      <span v-if="attachmentFeedbackText">{{ attachmentFeedbackText }}</span>
      <span v-if="attachmentProblem">{{ attachmentProblem }}</span>
    </div>

    <div
      class="thread-composer-shell"
      :class="{
        'thread-composer-shell--no-top-radius': hasQueueAbove,
        'thread-composer-shell--drag-active': isDragActive,
      }"
    >
      <div v-if="selectedImages.length > 0" class="thread-composer-attachments">
        <div v-for="image in selectedImages" :key="image.id" class="thread-composer-attachment">
          <button
            class="thread-composer-attachment-preview"
            type="button"
            :aria-label="t('Open image preview')"
            @click.stop="openImageModal(image.url)"
          >
            <img class="thread-composer-attachment-image" :src="image.url" :alt="image.name || t('Selected image')" />
          </button>
          <button
            class="thread-composer-attachment-remove"
            type="button"
            :aria-label="`Remove ${image.name || 'image'}`"
            :disabled="isInteractionDisabled"
            @click.stop="removeImage(image.id)"
          >
            x
          </button>
        </div>
      </div>

      <div v-if="folderUploadGroups.length > 0" class="thread-composer-folder-chips">
        <span v-for="group in folderUploadGroups" :key="group.id" class="thread-composer-folder-chip">
          <IconTablerFolder class="thread-composer-folder-chip-icon" />
          <span class="thread-composer-folder-chip-name" :title="group.name">{{ group.name }}</span>
          <span class="thread-composer-folder-chip-meta">
            <template v-if="group.isUploading">
              {{ getFolderUploadPercent(group) }}% uploading ({{ group.processed }}/{{ group.total }})
            </template>
            <template v-else>
              {{ group.filePaths.length }} file{{ group.filePaths.length === 1 ? '' : 's' }}
            </template>
          </span>
          <button
            class="thread-composer-folder-chip-remove"
            type="button"
            :aria-label="`Remove folder ${group.name}`"
            :disabled="isInteractionDisabled"
            @click="removeFolderAttachment(group.id)"
          >×</button>
        </span>
      </div>

      <div v-if="standaloneFileAttachments.length > 0" class="thread-composer-file-chips">
        <span v-for="att in standaloneFileAttachments" :key="att.fsPath" class="thread-composer-file-chip">
          <IconTablerFilePencil class="thread-composer-file-chip-icon" />
          <span class="thread-composer-file-chip-name" :title="att.fsPath">{{ att.label }}</span>
          <button
            class="thread-composer-file-chip-remove"
            type="button"
            :aria-label="`Remove ${att.label}`"
            :disabled="isInteractionDisabled"
            @click="removeFileAttachment(att.fsPath)"
          >×</button>
        </span>
      </div>

      <div v-if="selectedMentions.length > 0" class="thread-composer-chat-chips">
        <span v-for="mention in selectedMentions" :key="mention.path" class="thread-composer-chat-chip">
          <IconChatBubble class="thread-composer-chat-chip-icon" />
          <span class="thread-composer-chat-chip-name" :title="mention.path">{{ mention.name }}</span>
          <button
            class="thread-composer-chat-chip-remove"
            type="button"
            :aria-label="t('Remove chat reference {name}', { name: mention.name })"
            :disabled="isInteractionDisabled"
            @click="removeChatMention(mention.path)"
          >×</button>
        </span>
      </div>

      <div v-if="selectedSkills.length > 0" class="thread-composer-skill-chips">
        <span v-for="skill in selectedSkills" :key="skill.path" class="thread-composer-skill-chip">
          <button
            class="thread-composer-skill-chip-name"
            type="button"
            :title="skillMarkdownPath(skill.path)"
            :aria-label="t('Open {name} SKILL.md', { name: skill.displayName || skill.name })"
            @click="openSkillMarkdown(skill)"
          >
            {{ skill.displayName || skill.name }}
          </button>
          <button
            class="thread-composer-skill-chip-remove"
            type="button"
            :aria-label="t('Remove skill {name}', { name: skill.displayName || skill.name })"
            @click="removeSkill(skill.path)"
          >×</button>
        </span>
      </div>

      <div
        class="thread-composer-input-wrap"
        :class="{
          'thread-composer-input-wrap--drag-active': isDragActive,
          'thread-composer-input-wrap--expanded': isComposerExpanded,
        }"
        @dragenter="onInputDragEnter"
        @dragover="onInputDragOver"
        @dragleave="onInputDragLeave"
        @drop="onInputDrop"
      >
        <div v-if="isDragActive" class="thread-composer-drop-overlay" aria-hidden="true">
          <span class="thread-composer-drop-overlay-copy">{{ t('Drop images or files') }}</span>
        </div>
        <div
          v-if="isPromptHistorySearchOpen"
          ref="promptHistorySearchRootRef"
          class="thread-composer-prompt-history"
          role="dialog"
          :aria-label="t('Prompt history')"
        >
          <input
            ref="promptHistorySearchInputRef"
            v-model="promptHistoryQuery"
            class="thread-composer-prompt-history-input"
            type="search"
            :aria-label="t('Search previous prompts...')"
            :placeholder="t('Search previous prompts...')"
            @keydown.stop="onPromptHistorySearchKeydown"
          />
          <div v-if="promptHistoryResults.length > 0" class="thread-composer-prompt-history-list" role="listbox">
            <button
              v-for="(prompt, index) in promptHistoryResults"
              :key="prompt"
              class="thread-composer-prompt-history-row"
              :class="{ 'is-active': index === promptHistoryHighlightedIndex }"
              type="button"
              role="option"
              :aria-selected="index === promptHistoryHighlightedIndex"
              @pointerenter="promptHistoryHighlightedIndex = index"
              @click="selectPromptHistoryResult(prompt)"
            >{{ promptHistoryPreview(prompt) }}</button>
          </div>
          <p v-else class="thread-composer-prompt-history-empty">{{ t('No previous prompts') }}</p>
        </div>
        <div
          v-else-if="isComposerAutocompleteOpen"
          ref="composerAutocompleteRootRef"
          class="thread-composer-autocomplete"
          role="listbox"
          :aria-label="composerAutocompleteAriaLabel"
        >
          <div v-if="composerAutocompleteOptions.length > 0" class="thread-composer-autocomplete-list">
            <button
              v-for="(option, index) in composerAutocompleteOptions"
              :key="option.key"
              class="thread-composer-autocomplete-row"
              :class="{ 'is-active': index === composerAutocompleteHighlightedIndex }"
              type="button"
              role="option"
              :aria-selected="index === composerAutocompleteHighlightedIndex"
              @pointerenter="composerAutocompleteHighlightedIndex = index"
              @mousedown.prevent="applyComposerAutocompleteOption(option)"
            >
              <span class="thread-composer-autocomplete-lead">
                <span class="thread-composer-autocomplete-name">
                  {{ option.kind === 'command' ? `/${option.label}` : option.label }}
                </span>
                <span v-if="option.kind === 'skill'" class="thread-composer-autocomplete-type">[Skill]</span>
              </span>
              <span class="thread-composer-autocomplete-description">{{ t(option.description) }}</span>
            </button>
          </div>
          <div v-else class="thread-composer-autocomplete-empty">
            {{ activeComposerAutocomplete?.trigger === '/' ? t('No matching commands') : t('No matching skills') }}
          </div>
          <div class="thread-composer-autocomplete-footer">{{ t('Press Enter to insert or Esc to close') }}</div>
        </div>
        <div v-else-if="isFileMentionOpen" class="thread-composer-file-mentions">
          <template v-if="fileMentionSuggestions.length > 0">
            <button
              v-for="(item, index) in fileMentionSuggestions"
              :key="item.path"
              class="thread-composer-file-mention-row"
              :class="{ 'is-active': index === fileMentionHighlightedIndex }"
              type="button"
              @mousedown.prevent="applyFileMention(item)"
            >
              <span
                v-if="getMentionBadgeText(item.path)"
                class="thread-composer-file-mention-icon-badge"
                :class="`is-${getMentionBadgeClass(item.path)}`"
              >
                {{ getMentionBadgeText(item.path) }}
              </span>
              <span v-else-if="isMarkdownFile(item.path)" class="thread-composer-file-mention-icon-markdown">↓</span>
              <IconTablerFilePencil v-else class="thread-composer-file-mention-icon-file" />
              <span class="thread-composer-file-mention-text">
                <span class="thread-composer-file-mention-name">{{ getMentionFileName(item.path) }}</span>
                <span v-if="getMentionDirName(item.path)" class="thread-composer-file-mention-dir">{{ getMentionDirName(item.path) }}</span>
              </span>
            </button>
          </template>
          <div v-else class="thread-composer-file-mention-empty">{{ t('No matching files') }}</div>
        </div>
        <textarea
          ref="inputRef"
          v-model="draft"
          class="thread-composer-input"
          rows="1"
          :placeholder="placeholderText"
          :disabled="isInteractionDisabled"
          @input="onInputChange"
          @keydown="onInputKeydown"
          @paste="onInputPaste"
        />
        <button
          v-if="hasExpandedComposerToggle"
          class="thread-composer-expand"
          type="button"
          :aria-label="isComposerExpanded ? t('Exit full screen composer') : t('Expand composer')"
          :title="isComposerExpanded ? t('Exit full screen composer') : t('Expand composer')"
          :disabled="isInteractionDisabled"
          @click="toggleComposerExpanded"
        >
          <IconTablerMinimize v-if="isComposerExpanded" class="thread-composer-expand-icon" />
          <IconTablerMaximize v-else class="thread-composer-expand-icon" />
        </button>
      </div>

      <div
        class="thread-composer-controls"
        :class="{ 'thread-composer-controls--recording': isDictationRecording }"
      >
        <div class="thread-composer-leading-controls">
          <div ref="attachMenuRootRef" class="thread-composer-attach">
          <button
            class="thread-composer-attach-trigger"
            type="button"
            :aria-label="t('Add photos & files')"
            :disabled="isInteractionDisabled"
            :aria-expanded="isAttachMenuOpen"
            :aria-controls="attachMenuId"
            aria-haspopup="dialog"
            @click="toggleAttachMenu"
          >
            +
          </button>

          <Teleport to="body">
          <div
            v-if="isAttachMenuOpen"
            :id="attachMenuId"
            ref="attachMenuRef"
            class="thread-composer-attach-menu"
            :class="{ 'is-file-search': isAttachFileSearchOpen }"
            :style="attachMenuStyle"
            role="dialog"
            aria-label="添加与输入设置"
          >
            <div v-if="isAttachFileSearchOpen" class="thread-composer-attach-search">
              <div class="thread-composer-attach-search-header">
                <button
                  class="thread-composer-attach-search-back"
                  type="button"
                  :aria-label="t('Back to attachments')"
                  @click="closeAttachFileSearch"
                >
                  ‹
                </button>
                <input
                  ref="attachFileSearchInputRef"
                  v-model="attachFileSearchQuery"
                  class="thread-composer-attach-search-input"
                  type="search"
                  :aria-label="t('Search files and chats')"
                  :placeholder="t('Search files and chats...')"
                  @keydown.stop="onAttachFileSearchKeydown"
                />
              </div>
              <div
                v-if="attachFileSearchQuery.trim()"
                class="thread-composer-attach-search-results"
                role="listbox"
                :aria-label="t('Search files and chats')"
              >
                <template v-if="attachSearchResults.length > 0">
                  <button
                    v-for="(result, index) in attachSearchResults"
                    :key="result.path"
                    class="thread-composer-attach-search-result"
                    :class="{ 'is-active': index === attachFileSearchHighlightedIndex }"
                    type="button"
                    role="option"
                    :aria-selected="index === attachFileSearchHighlightedIndex"
                    @click="selectAttachSearchResult(result)"
                  >
                    <IconChatBubble v-if="result.kind === 'chat'" class="thread-composer-attach-search-chat-icon" />
                    <IconTablerFilePencil v-else class="thread-composer-attach-search-result-icon" />
                    <span class="thread-composer-attach-search-result-text">
                      <span class="thread-composer-attach-search-result-name">{{ result.name }}</span>
                      <span v-if="result.subtitle" class="thread-composer-attach-search-result-dir">{{ result.subtitle }}</span>
                    </span>
                  </button>
                </template>
                <p v-if="isAttachFileSearchLoading" class="thread-composer-attach-search-status">{{ t('Searching files...') }}</p>
                <p v-else-if="attachFileSearchError" class="thread-composer-attach-search-status">{{ t('Could not search files') }}</p>
                <p v-else-if="attachSearchResults.length === 0" class="thread-composer-attach-search-status">{{ t('No matching files or chats') }}</p>
              </div>
              <p v-else class="thread-composer-attach-search-status">{{ t('Type to search files and chats') }}</p>
            </div>
            <template v-else>
            <div class="thread-composer-menu-label">添加</div>
            <button
              class="thread-composer-attach-item"
              type="button"
              :disabled="isInteractionDisabled"
              @click="openAttachFileSearch"
            >
              {{ t('Search files and chats') }}
            </button>
            <button v-if="!isMobile && isDictationSupported" class="thread-composer-attach-item" type="button" :disabled="isInteractionDisabled" @click="closeAttachMenu(); onDictationToggle()">语音输入</button>
            <ComposerPermissionDropdown v-if="isMobile" class="thread-composer-mobile-permission"
              :native="nativePermissionsAvailable" :native-profile="nativePermissionProfile" :profiles="nativePermissionProfiles || []"
              :model-value="selectedCodexPermissionMode" :disabled="isPermissionModeDisabled || nativePermissionBusy" :error="nativePermissionError" :loading="nativePermissionLoading"
              @opened="emit('load-native-permissions')" @update:model-value="onPermissionModeSelect" @select-native="emit('select-native-permission', $event)" />
            <ComposerSearchDropdown
              class="thread-composer-skill-menu-control"
              :options="skillDropdownOptions"
              :selected-values="selectedSkillPaths"
              :placeholder="t('Skills')"
              :search-placeholder="t('Search skills and prompts...')"
              :create-label="t('Add new prompt')"
              :allow-remove="true"
              :remove-label="t('Remove prompt')"
              :display-label-override="isMobile ? mobileSkillSummary : undefined"
              :auto-focus-search="!isMobile"
              open-direction="up"
              :disabled="isComposerConfigDisabled"
              @toggle="onSkillDropdownToggle"
              @create="onCreatePrompt"
              @remove="onRemovePrompt"
            />
            <template v-if="$slots['session-controls']">
              <button type="button" class="thread-composer-attach-item" @click="closeAttachMenu(); emit('open-native-permissions')">会话控制 <span class="thread-composer-menu-description">运行、权限与队列</span></button>
              <button type="button" class="thread-composer-attach-item" @click="closeAttachMenu(); emit('open-native-goal')">目标 <span class="thread-composer-menu-description">设置持续完成的任务</span></button>
              <button type="button" class="thread-composer-attach-item" @click="closeAttachMenu(); emit('open-native-extensions')">扩展 <span class="thread-composer-menu-description">插件、语音与远控</span></button>
            </template>
            <button
              class="thread-composer-attach-item"
              type="button"
              :disabled="isInteractionDisabled"
              @click="triggerPhotoLibrary"
            >
              {{ t('Add photos & files') }}
            </button>
            <button class="thread-composer-attach-item" type="button" :disabled="isInteractionDisabled || pendingAttachmentCount > 0"
              :title="t('Select JPEG or PNG files to upload smaller JPEG copies. Transparency becomes white; originals are unchanged.')"
              @click="smallerImageInputRef?.click()">
              {{ t('Add smaller images (JPEG copies)') }}
            </button>
            <button
              class="thread-composer-attach-item"
              type="button"
              :disabled="isInteractionDisabled"
              @click="triggerFolderPicker"
            >
              {{ t('Add folder') }}
            </button>
            <button
              class="thread-composer-attach-item"
              type="button"
              :disabled="isInteractionDisabled"
              @click="triggerCameraCapture"
            >
              {{ t('Take photo') }}
            </button>
            <div class="thread-composer-attach-separator" />
            <div class="thread-composer-attach-mode">
              <span class="thread-composer-attach-mode-label">{{ t('In-progress send') }}</span>
              <div class="thread-composer-attach-mode-buttons">
                <button
                  class="thread-composer-attach-mode-button"
                  :class="{ 'is-active': activeInProgressMode === 'steer' }"
                  type="button"
                  :disabled="isInteractionDisabled"
                  @click="setActiveInProgressMode('steer')"
                >
                  {{ t('Steer') }}
                </button>
                <button
                  class="thread-composer-attach-mode-button"
                  :class="{ 'is-active': activeInProgressMode === 'queue' }"
                  type="button"
                  :disabled="isInteractionDisabled"
                  @click="setActiveInProgressMode('queue')"
                >
                  {{ t('Queue') }}
                </button>
              </div>
            </div>
            <div class="thread-composer-attach-separator" />
            <button
              v-if="isFastModeVisible"
              class="thread-composer-attach-setting"
              type="button"
              role="switch"
              :aria-checked="selectedSpeedMode === 'fast'"
              :aria-label="`${t('Fast mode')} ${selectedSpeedMode === 'fast' ? t('enabled') : t('disabled')}`"
              :disabled="isSpeedToggleDisabled"
              @click="onToggleSpeedMode"
            >
              <span class="thread-composer-attach-setting-copy">
                <span class="thread-composer-attach-setting-label">{{ t('Fast mode') }}</span>
                <span class="thread-composer-attach-setting-description">{{ speedModeDescription }}</span>
                <span class="thread-composer-attach-setting-description">{{ t(activeThreadId && activeThreadId !== '__new-thread__' ? 'Only this chat; preserved after reload.' : 'For this new chat only.') }}</span>
              </span>
              <span
                class="thread-composer-attach-switch"
                :class="{
                  'is-on': selectedSpeedMode === 'fast',
                  'is-busy': isUpdatingSpeedMode,
                  'is-disabled': isSpeedToggleDisabled,
                }"
              />
            </button>
            <button
              class="thread-composer-attach-setting"
              type="button"
              role="switch"
              :aria-checked="isPlanModeSelected"
              :aria-label="isPlanModeSelected ? t('Disable plan mode') : t('Enable plan mode')"
              :disabled="isComposerConfigDisabled"
              @click="toggleCollaborationMode"
            >
              <span class="thread-composer-attach-setting-copy">
                <span class="thread-composer-attach-setting-label">{{ t('Plan mode') }}</span>
                <span class="thread-composer-attach-setting-description">{{ t('Asks with a form when clarification is needed') }}</span>
              </span>
              <span
                class="thread-composer-attach-switch"
                :class="{ 'is-on': isPlanModeSelected }"
              />
            </button>
            <button
              class="thread-composer-attach-setting"
              type="button"
              role="switch"
              :aria-checked="clarifyBeforePlanning"
              :aria-label="clarifyBeforePlanning ? t('Disable ask first') : t('Enable ask first')"
              :disabled="isComposerConfigDisabled"
              @click="toggleClarifyBeforePlanning"
            >
              <span class="thread-composer-attach-setting-copy">
                <span class="thread-composer-attach-setting-label">{{ t('Ask first, then plan') }}</span>
                <span class="thread-composer-attach-setting-description">{{ t('Applies to the next message only') }}</span>
              </span>
              <span
                class="thread-composer-attach-switch"
                :class="{ 'is-on': clarifyBeforePlanning }"
              />
            </button>
            </template>
            </div>
          </Teleport>
          </div>

          <template v-if="!isDictationRecording">
            <div class="thread-composer-session-slot"><slot name="session-controls" /></div>
            <ComposerPermissionDropdown
              v-if="!isMobile" class="thread-composer-control thread-composer-permission-control"
              :native="nativePermissionsAvailable" :native-profile="nativePermissionProfile" :profiles="nativePermissionProfiles || []"
              :model-value="selectedCodexPermissionMode" :disabled="isPermissionModeDisabled || nativePermissionBusy"
              :error="nativePermissionError" :loading="nativePermissionLoading" @opened="emit('load-native-permissions')"
              @update:model-value="onPermissionModeSelect" @select-native="emit('select-native-permission', $event)"
            />


          </template>
        </div>



        <button
          v-if="!isDictationRecording && isPlanModeSelected"
          class="thread-composer-plan-mode-indicator"
          type="button"
          :aria-label="t('Disable plan mode')"
          :title="t('Disable plan mode')"
          @click="toggleCollaborationMode"
        >
          <span class="thread-composer-plan-mode-indicator-dot" aria-hidden="true" />
          {{ t('Plan mode') }}
        </button>

        <button
          v-if="!isDictationRecording && clarifyBeforePlanning"
          class="thread-composer-plan-mode-indicator thread-composer-clarify-first-indicator"
          type="button"
          :aria-label="t('Disable ask first')"
          :title="t('Applies to the next message only')"
          @click="toggleClarifyBeforePlanning"
        >
          <span class="thread-composer-plan-mode-indicator-dot" aria-hidden="true" />
          {{ t('Ask first') }}
        </button>

        <div
          class="thread-composer-actions"
          :class="{ 'thread-composer-actions--recording': isDictationRecording }"
        >
          <div v-if="dictationState === 'recording'" class="thread-composer-dictation-waveform-wrap" aria-hidden="true">
            <canvas ref="dictationWaveformCanvasRef" class="thread-composer-dictation-waveform" />
          </div>

          <span v-if="dictationState === 'recording'" class="thread-composer-dictation-timer">
            {{ dictationDurationLabel }}
          </span>

          <div
            v-if="contextUsageView"
            ref="contextUsageRootRef"
            class="thread-composer-context"
            :class="[
              `is-${contextUsageView.tone}`,
              { 'is-open': isContextDetailsOpen },
            ]"
            @keydown.esc.stop.prevent="closeContextUsageDetails"
          >
            <button
              class="thread-composer-context-button"
              type="button"
              :style="contextUsageRingStyle"
              :aria-label="contextUsageButtonAriaLabel"
              :aria-expanded="isContextDetailsOpen"
              @click.stop="toggleContextUsageDetails"
            >
              <svg class="thread-composer-context-ring" viewBox="0 0 20 20" fill="none" stroke-width="3" aria-hidden="true"><circle cx="10" cy="10" r="7" /><circle cx="10" cy="10" r="7" pathLength="100" :stroke-dasharray="`${contextUsageUsedPercent} 100`" stroke-linecap="round" /></svg>
              <span class="thread-composer-context-button-label">{{ contextUsagePercentLabel }}</span>
            </button>
            <div
              class="thread-composer-context-popover"
              :class="{ 'is-detail': isContextDetailsOpen }"
              role="status"
            >
              <div class="thread-composer-context-popover-title">{{ t('Context') }}</div>
              <div class="thread-composer-context-popover-summary">
                {{ contextUsageView.summaryText }}
              </div>
              <dl v-if="isContextDetailsOpen" class="thread-composer-context-popover-list">
                <template v-for="row in contextUsageView.detailRows" :key="row.label">
                  <dt>{{ row.label }}</dt>
                  <dd>{{ row.value }}</dd>
                </template>
              </dl>
              <div v-else class="thread-composer-context-popover-hint">
                {{ contextUsageView.detailRows[0]?.value }}
              </div>
            </div>
          </div>

        <ComposerModelReasoningDropdown
          :key="activeThreadId"
          v-if="!isDictationRecording"
          class="thread-composer-control thread-composer-model-reasoning-control"
          :selected-model="selectedModel"
          :selected-reasoning-effort="selectedReasoningEffort"
          :selected-speed-mode="selectedSpeedMode"
          :is-fast-mode-supported="isFastModeSupported"
          :model-options="modelOptions"
          :reasoning-options="reasoningOptions"
          :default-reasoning-effort="modelCapabilities?.[selectedModel]?.defaultReasoningEffort"
          open-direction="up"
          :disabled="isComposerConfigDisabled"
          :capability-notice="modelCapabilityNotice"
          @update:selected-model="onModelSelect"
          @update:selected-reasoning-effort="onReasoningEffortSelect"
        />

          <button
            v-if="isDictationSupported && (isMobile || isDictationRecording)"
            class="thread-composer-mic"
            :class="{
              'thread-composer-mic--active': dictationState === 'recording',
            }"
            type="button"
            :aria-label="dictationButtonLabel"
            :title="dictationButtonLabel"
            :disabled="isInteractionDisabled"
            @click="onDictationToggle"
            @pointerdown="onDictationPressStart"
            @pointerup="onDictationPressEnd"
            @pointercancel="onDictationPressEnd"
          >
            <IconTablerPlayerStopFilled
              v-if="dictationState === 'recording'"
              class="thread-composer-mic-icon thread-composer-mic-icon--stop"
            />
            <IconTablerMicrophone v-else class="thread-composer-mic-icon" />
          </button>


          <button
            v-if="isTurnInProgress && !hasSubmitContent"
            class="thread-composer-stop"
            type="button"
            :aria-label="isStopPending ? t('Saving thread before stop is available') : t('Stop')"
            :title="isStopPending ? t('Saving thread before stop is available') : t('Stop')"
            :disabled="disabled || !activeThreadId || isInterruptingTurn || isStopPending"
            @click="onInterrupt"
          >
            <span v-if="isStopPending" class="thread-composer-stop-spinner" aria-hidden="true" />
            <IconTablerPlayerStopFilled v-else class="thread-composer-stop-icon" />
          </button>
          <button
            v-else
            class="thread-composer-submit"
            :class="{ 'thread-composer-submit--queue': isTurnInProgress && activeInProgressMode === 'queue' }"
            type="button"
            :aria-label="isTurnInProgress && activeInProgressMode === 'queue' ? t('Queue message') : t('Send message')"
            :title="isTurnInProgress ? `${t('Send')} ${activeInProgressMode === 'queue' ? t('Queue') : t('Steer')}` : t('Send')"
            :disabled="!canSubmit"
            @click="onSubmit(isTurnInProgress ? activeInProgressMode : 'steer')"
          >
            <IconTablerArrowUp class="thread-composer-submit-icon" />
          </button>
        </div>
      </div>

    </div>
    <Teleport to="body">
      <div v-if="modalImageUrl.length > 0" class="thread-composer-image-modal-backdrop" @click="closeImageModal">
        <div class="thread-composer-image-modal-content" @click.stop>
          <button class="thread-composer-image-modal-close" type="button" :aria-label="t('Close image preview')" @click="closeImageModal">
            <IconTablerX class="thread-composer-image-modal-close-icon" />
          </button>
          <img class="thread-composer-image-modal-image" :src="modalImageUrl" :alt="t('Expanded message image')" />
        </div>
      </div>
    </Teleport>

    <input
      ref="photoLibraryInputRef"
      class="thread-composer-hidden-input"
      type="file"
      multiple
      :disabled="isInteractionDisabled"
      @change="onPhotoLibraryChange"
    />
    <input
      ref="cameraCaptureInputRef"
      class="thread-composer-hidden-input"
      type="file"
      accept="image/*"
      capture="environment"
      :disabled="isInteractionDisabled"
      @change="onCameraCaptureChange"
    />
    <input ref="smallerImageInputRef" class="thread-composer-hidden-input" type="file"
      accept="image/jpeg,image/png" multiple :disabled="isInteractionDisabled" @change="onSmallerImageChange" />
    <input
      ref="folderPickerInputRef"
      class="thread-composer-hidden-input"
      type="file"
      multiple
      webkitdirectory
      directory
      :disabled="isInteractionDisabled"
      @change="onFolderPickerChange"
    />
  </form>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue'
import type {
  CollaborationModeKind,
  CollaborationModeOption,
  CodexPermissionMode,
  ReasoningEffort,
  SpeedMode,
  UiModelCapability,
  UiProjectGroup,
  UiRateLimitSnapshot,
  UiThreadMention,
  UiRateLimitWindow,
  UiThreadTokenUsage,
  UiTokenUsageBreakdown,
} from '../../types/codex'
import { useDictation } from '../../composables/useDictation'
import { useMobile } from '../../composables/useMobile'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { sortModelIdsByStrength } from '../../modelSort'
import { searchComposerChats } from './composerChatSearch'
import { makeSmallerImage } from './smallerImage'
import { CodexApiError } from '../../api/codexErrors'
import {
  appendPromptHistory,
  readPromptHistory,
  searchPromptHistory,
  writePromptHistory,
} from './composerPromptHistory'
import {
  createComposerPrompt,
  getComposerPrompts,
  removeComposerPrompt,
  searchComposerFiles,
  uploadFile,
  type ComposerFileSuggestion,
  type ComposerPromptInfo,
} from '../../api/codexGateway'
import IconTablerArrowUp from '../icons/IconTablerArrowUp.vue'
import IconTablerChevronDown from '../icons/IconTablerChevronDown.vue'
import IconTablerChevronLeft from '../icons/IconTablerChevronLeft.vue'
import IconTablerChevronRight from '../icons/IconTablerChevronRight.vue'
import IconChatBubble from '../icons/IconChatBubble.vue'
import IconTablerFilePencil from '../icons/IconTablerFilePencil.vue'
import IconTablerFolder from '../icons/IconTablerFolder.vue'
import IconTablerMaximize from '../icons/IconTablerMaximize.vue'
import IconTablerMicrophone from '../icons/IconTablerMicrophone.vue'
import IconTablerMinimize from '../icons/IconTablerMinimize.vue'
import IconTablerPlayerStopFilled from '../icons/IconTablerPlayerStopFilled.vue'
import IconTablerSettings from '../icons/IconTablerSettings.vue'
import IconTablerX from '../icons/IconTablerX.vue'
import ComposerDropdown from './ComposerDropdown.vue'
import ComposerModelReasoningDropdown from './ComposerModelReasoningDropdown.vue'
import ComposerPermissionDropdown from './ComposerPermissionDropdown.vue'
import type { NativePermissionProfile } from '../../nativeThreadControls'
import ComposerSearchDropdown from './ComposerSearchDropdown.vue'
import {
  buildSlashCommandInsertion,
  filterComposerSkills,
  filterComposerSlashCommands,
  findComposerAutocompleteMatch,
  parseComposerPlanCommand,
  replaceComposerAutocompleteMatch,
  type ComposerAutocompleteMatch,
  type ComposerSlashCommand,
} from './composerAutocomplete'

type SkillSourceBadge = {
  badge: string
  badgeLabel: string
  badgeTone: 'repo' | 'system' | 'plugin' | 'user' | 'prompt'
}

type SkillItem = { name: string; displayName?: string; description: string; path: string; scope?: string; enabled?: boolean }


type ComposerAutocompleteOption = {
  key: string
  kind: 'command' | 'skill'
  label: string
  description: string
  command?: ComposerSlashCommand
  skill?: SkillItem
}

const props = defineProps<{
  activeThreadId: string
  cwd?: string
  chatSearchGroups?: UiProjectGroup[]
  collaborationModes?: CollaborationModeOption[]
  selectedCollaborationMode: CollaborationModeKind
  models: string[]
  modelCapabilities?: Record<string, UiModelCapability>
  selectedModel: string
  selectedReasoningEffort: ReasoningEffort | ''
  selectedSpeedMode: SpeedMode
  isFastModeSupported?: boolean
  selectedCodexPermissionMode: CodexPermissionMode
  nativePermissionsAvailable?: boolean
  nativePermissionProfile?: string | null
  nativePermissionProfiles?: NativePermissionProfile[]
  nativePermissionLoading?: boolean
  nativePermissionError?: string
  nativePermissionBusy?: boolean
  skills?: SkillItem[]
  threadTokenUsage?: UiThreadTokenUsage | null
  codexQuota?: UiRateLimitSnapshot | null
  isTurnInProgress?: boolean
  isStopPending?: boolean
  isInterruptingTurn?: boolean
  isUpdatingSpeedMode?: boolean
  isUpdatingPermissionMode?: boolean
  disabled?: boolean
  hasQueueAbove?: boolean
  sendWithEnter?: boolean
  inProgressSubmitMode?: 'steer' | 'queue'
  awaitSubmitAcknowledgement?: boolean
  dictationClickToToggle?: boolean
  dictationAutoSend?: boolean
  dictationLanguage?: string
}>()

export type FileAttachment = { label: string; path: string; fsPath: string }

type AttachSearchResult = {
  kind: 'chat' | 'file'
  name: string
  path: string
  subtitle: string
}

export type ComposerDraftPayload = {
  text: string
  imageUrls: string[]
  fileAttachments: FileAttachment[]
  skills: Array<{ name: string; path: string }>
  mentions?: UiThreadMention[]
}

export type SubmitPayload = {
  text: string
  imageUrls: string[]
  fileAttachments: FileAttachment[]
  skills: Array<{ name: string; path: string }>
  mentions: UiThreadMention[]
  mode: 'steer' | 'queue'
  collaborationModeOverride?: CollaborationModeKind
  persistCollaborationMode?: boolean
  collaborationModeDeveloperInstructions?: string
  acknowledge?: (accepted: boolean) => void
}

export type ThreadComposerExposed = {
  hydrateDraft: (payload: ComposerDraftPayload) => void
  appendTextToDraft: (text: string) => void
  hasUnsavedDraft: () => boolean
}

const emit = defineEmits<{
  submit: [payload: SubmitPayload]
  interrupt: []
  'copy-last-response': []
  'update:selected-collaboration-mode': [mode: CollaborationModeKind]
  'update:selected-model': [modelId: string]
  'update:selected-reasoning-effort': [effort: ReasoningEffort | '']
  'update:selected-speed-mode': [mode: SpeedMode]
  'update:selected-codex-permission-mode': [mode: CodexPermissionMode]
  'open-native-permissions': []
  'load-native-permissions': []
  'select-native-permission': [id: string]
  'open-native-goal': []
  'open-native-extensions': []
}>()
const { t, uiLanguage } = useUiLanguage()

const CLARIFY_BEFORE_PLANNING_INSTRUCTIONS = [
  'Stay in planning mode and do not modify files or execute the plan.',
  'Before presenting the plan, use request_user_input to ask about every material ambiguity that could change the implementation.',
  'If the request is already fully specified, proceed directly to the plan without asking a redundant question.',
].join(' ')

type SelectedImage = {
  id: string
  name: string
  url: string
}

type FolderUploadGroup = {
  id: string
  name: string
  total: number
  processed: number
  filePaths: string[]
  isUploading: boolean
}

type AttachmentBatchStats = {
  total: number
  succeeded: number
  failed: number
}

const PASTED_TEXT_FILE_THRESHOLD = 2000
const PROMPT_OPTION_PREFIX = 'prompt:'

const draft = ref('')
const promptHistory = ref<string[]>(readPromptHistory(getPromptHistoryStorage()))
const promptHistoryCursor = ref<number | null>(null)
const isPromptHistorySearchOpen = ref(false)
const promptHistoryQuery = ref('')
const promptHistoryHighlightedIndex = ref(0)
const promptHistoryResults = computed(() => searchPromptHistory(promptHistory.value, promptHistoryQuery.value))
let draftBeforePromptHistory = ''
const awaitingSubmissionThreads = ref(new Set<string>())
const clarifyBeforePlanning = ref(false)
const selectedImages = ref<SelectedImage[]>([])
const selectedSkills = ref<SkillItem[]>([])
const selectedMentions = ref<UiThreadMention[]>([])
const savedPrompts = ref<ComposerPromptInfo[]>([])
const fileAttachments = ref<FileAttachment[]>([])
const folderUploadGroups = ref<FolderUploadGroup[]>([])
const modalImageUrl = ref('')

const dictationFeedback = ref('')
const pendingAttachmentCount = ref(0)
const attachmentBatchStats = ref<AttachmentBatchStats | null>(null)
const attachmentProblem = ref('')
const isDragActive = ref(false)
const {
  state: dictationState,
  isSupported: isDictationSupported,
  recordingDurationMs,
  waveformCanvasRef: dictationWaveformCanvasRef,
  startRecording,
  stopRecording,
  toggleRecording,
  cancel: cancelDictation,
} = useDictation({
  getLanguage: () => props.dictationLanguage ?? 'auto',
  onTranscript: (text) => {
    draft.value = draft.value ? `${draft.value}\n${text}` : text
    dictationFeedback.value = ''
    if (props.dictationAutoSend !== false) {
      const mode = props.isTurnInProgress ? activeInProgressMode.value : 'steer'
      onSubmit(mode)
      return
    }
    nextTick(() => inputRef.value?.focus())
  },
  onEmpty: () => {
    dictationFeedback.value = props.dictationClickToToggle
      ? t('No speech detected. Click again after speaking.')
      : t('No speech detected. Hold the mic and speak.')
  },
  onError: (error) => {
    if (error instanceof DOMException && error.name === 'NotAllowedError') {
      dictationFeedback.value = t('Microphone access was denied.')
      return
    }
    dictationFeedback.value = error instanceof Error ? error.message : t('Dictation failed.')
  },
})
const attachMenuRootRef = ref<HTMLElement | null>(null)
const attachMenuRef = ref<HTMLElement | null>(null)
const attachMenuId = `composer-add-${useId()}`
const attachMenuStyle = ref<Record<string, string>>({})
let attachMenuObserver: ResizeObserver | null = null
let attachMenuFrame = 0
const attachFileSearchInputRef = ref<HTMLInputElement | null>(null)
const contextUsageRootRef = ref<HTMLElement | null>(null)
const composerAutocompleteRootRef = ref<HTMLElement | null>(null)
const promptHistorySearchRootRef = ref<HTMLElement | null>(null)
const promptHistorySearchInputRef = ref<HTMLInputElement | null>(null)
const photoLibraryInputRef = ref<HTMLInputElement | null>(null)
const smallerImageInputRef = ref<HTMLInputElement | null>(null)
const cameraCaptureInputRef = ref<HTMLInputElement | null>(null)
const folderPickerInputRef = ref<HTMLInputElement | null>(null)
const inputRef = ref<HTMLTextAreaElement | null>(null)
const { isMobile } = useMobile()
const isAttachMenuOpen = ref(false)
const isAttachFileSearchOpen = ref(false)
const attachFileSearchQuery = ref('')
const attachFileSearchSuggestions = ref<ComposerFileSuggestion[]>([])
const isAttachFileSearchLoading = ref(false)
const attachFileSearchError = ref(false)
const attachFileSearchHighlightedIndex = ref(0)
const attachSearchResults = computed<AttachSearchResult[]>(() => {
  const query = attachFileSearchQuery.value.trim()
  if (!query) return []
  const chats = searchComposerChats(props.chatSearchGroups ?? [], query, 8)
    .map((chat): AttachSearchResult => ({
      kind: 'chat',
      name: chat.title,
      path: `thread://${chat.id}?hostId=local`,
      subtitle: chat.projectName,
    }))
  const files = attachFileSearchSuggestions.value.map((file): AttachSearchResult => ({
    kind: 'file',
    name: getMentionFileName(file.path),
    path: file.path,
    subtitle: getMentionDirName(file.path),
  }))
  return [...chats, ...files].slice(0, 20)
})
const isContextDetailsOpen = ref(false)
const mentionStartIndex = ref<number | null>(null)
const mentionQuery = ref('')
const fileMentionSuggestions = ref<ComposerFileSuggestion[]>([])
const isFileMentionOpen = ref(false)
const fileMentionHighlightedIndex = ref(0)
const activeComposerAutocomplete = ref<ComposerAutocompleteMatch | null>(null)
const composerAutocompleteHighlightedIndex = ref(0)
const isComposerExpanded = ref(false)
const isDraftOverflowing = ref(false)
let composerOverflowMeasurementQueued = false
const draftGeneration = ref(0)
let fileMentionSearchToken = 0
let fileMentionDebounceTimer: ReturnType<typeof setTimeout> | null = null
let attachFileSearchToken = 0
let attachFileSearchDebounceTimer: ReturnType<typeof setTimeout> | null = null
let isHoldPressActive = false
let dragDepth = 0
let attachmentSessionToken = 0
const isAndroid = typeof navigator !== 'undefined' && /Android/i.test(navigator.userAgent)
const DRAFT_STORAGE_PREFIX = 'codex-web-local.thread-draft.v1.'
let lastActiveThreadId = ''

const reasoningEffortLabels: Record<ReasoningEffort, string> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max',
  ultra: 'Ultra',
}
const reasoningOptions = computed<Array<{ value: ReasoningEffort; label: string }>>(() => {
  const capability = props.modelCapabilities?.[props.selectedModel]
  const efforts = capability?.supportedReasoningEfforts ?? []
  const chinese: Record<ReasoningEffort, string> = { none: '关闭', minimal: '最小', low: '轻度', medium: '中', high: '高', xhigh: '极高', max: 'Max', ultra: 'Ultra' }
  return [...new Set(efforts)].sort((a, b) => Object.keys(reasoningEffortLabels).indexOf(a) - Object.keys(reasoningEffortLabels).indexOf(b)).map((value) => ({ value, label: uiLanguage.value === 'zh-CN' ? chinese[value] : reasoningEffortLabels[value] }))
})
function formatModelLabel(modelId: string): string {
  return modelId.trim().replace(/^gpt/i, 'GPT')
}

const modelOptions = computed(() =>
  sortModelIdsByStrength(props.models).map((modelId) => ({
    value: modelId,
    label: formatModelLabel(props.modelCapabilities?.[modelId]?.displayName || modelId),
  })),
)
const modelCapabilityNotice = computed(() => {
  const capability = props.modelCapabilities?.[props.selectedModel]
  if (capability?.metadataSource === 'bundled') return t('CLI bundled metadata; provider support is not verified.')
  if (!capability || capability.reasoningSupport === 'unknown') return t('Model capabilities are unknown; settings require provider support.')
  return t('Capabilities reported by the running Codex CLI; account restrictions may apply.')
})
const isPlanModeSelected = computed(() => props.selectedCollaborationMode === 'plan')

const isPlanModeWaitingForModel = computed(() =>
  props.selectedCollaborationMode === 'plan' && props.selectedModel.trim().length === 0,
)

const selectedSkillPaths = computed(() => selectedSkills.value.map((s) => s.path))
const mobileSkillSummary = computed(() => (
  selectedSkills.value.length > 0 ? `${t('Skills')} ${selectedSkills.value.length}` : t('Skills')
))
const skillDropdownOptions = computed(() =>
  [
    ...(props.skills ?? []).map((s) => {
      const source = skillSourceBadge(s)
      return {
        value: s.path,
        label: s.name,
        description: s.description,
        badge: source.badge,
        badgeLabel: source.badgeLabel,
        badgeTone: source.badgeTone,
        removable: false,
      }
    }),
    ...savedPrompts.value.map((prompt) => ({
      value: promptOptionValue(prompt.path),
      label: prompt.name,
      description: prompt.description,
      badge: 'T',
      badgeLabel: 'Prompt',
      badgeTone: 'prompt' as const,
      removable: true,
    })),
  ],
)
const composerAutocompleteOptions = computed<ComposerAutocompleteOption[]>(() => {
  const active = activeComposerAutocomplete.value
  if (!active) return []
  if (active.trigger === '/') {
    return filterComposerSlashCommands(active.query).map((command) => ({
      key: `command:${command.name}`,
      kind: 'command',
      label: command.name,
      description: command.description,
      command,
    }))
  }
  return filterComposerSkills(props.skills ?? [], active.query).map((skill) => ({
    key: `skill:${skill.path}`,
    kind: 'skill',
    label: skill.displayName || skill.name,
    description: skill.description,
    skill,
  }))
})
const isComposerAutocompleteOpen = computed(() => activeComposerAutocomplete.value !== null)
const composerAutocompleteAriaLabel = computed(() => (
  activeComposerAutocomplete.value?.trigger === '/' ? t('Slash commands') : t('Skill suggestions')
))

const canSubmit = computed(() => {
  if (awaitingSubmissionThreads.value.has(props.activeThreadId)) return false
  if (props.disabled) return false
  if (props.isUpdatingSpeedMode) return false
  if (!props.activeThreadId) return false
  if (isPlanModeWaitingForModel.value) return false
  if (pendingAttachmentCount.value > 0) return false
  return draft.value.trim().length > 0 || selectedImages.value.length > 0 || fileAttachments.value.length > 0 || selectedMentions.value.length > 0
})
const hasUnsavedDraft = computed(() =>
  draft.value.trim().length > 0
  || selectedImages.value.length > 0
  || selectedSkills.value.length > 0
  || selectedMentions.value.length > 0
  || fileAttachments.value.length > 0
  || folderUploadGroups.value.length > 0,
)
const standaloneFileAttachments = computed(() => {
  const grouped = new Set<string>()
  for (const group of folderUploadGroups.value) {
    for (const path of group.filePaths) grouped.add(path)
  }
  return fileAttachments.value.filter((att) => !grouped.has(att.fsPath))
})
const isInteractionDisabled = computed(() => props.disabled || !props.activeThreadId)
const isComposerConfigDisabled = computed(() => props.disabled || !props.activeThreadId)
const isFastModeSupported = computed(() => props.isFastModeSupported === true)
const isFastModeVisible = computed(() => isFastModeSupported.value || props.selectedSpeedMode === 'fast')
const isSpeedToggleDisabled = computed(() =>
  isInteractionDisabled.value
  || props.isUpdatingSpeedMode === true
  || (!isFastModeSupported.value && props.selectedSpeedMode !== 'fast'),
)
const isPermissionModeDisabled = computed(() =>
  isComposerConfigDisabled.value || props.isUpdatingPermissionMode === true,
)
const speedModeDescription = computed(() => {
  if (props.isUpdatingSpeedMode) {
    return t('Saving speed setting...')
  }
  if (!isFastModeSupported.value) {
    return t(props.modelCapabilities?.[props.selectedModel]?.fastModeSupport === 'unknown'
      ? 'Fast capability is unknown for this provider model.'
      : 'Fast mode is unavailable for this model. Turn it off to use Standard mode.')
  }
  return props.selectedSpeedMode === 'fast'
    ? props.modelCapabilities?.[props.selectedModel]?.fastDescription || t('Faster service tier; availability and usage depend on your provider.')
    : t('Default speed with normal credit usage')
})
const inProgressMode = computed<'steer' | 'queue'>(() =>
  props.inProgressSubmitMode === 'steer' ? 'steer' : 'queue',
)
const activeInProgressMode = ref<'steer' | 'queue'>(inProgressMode.value)
const isDictationRecording = computed(() => dictationState.value === 'recording')
const dictationButtonLabel = computed(() => {
  if (dictationState.value === 'recording') return t('Stop dictation')
  return props.dictationClickToToggle ? t('Click to dictate') : t('Hold to dictate')
})
const dictationErrorText = computed(() =>
  dictationState.value === 'idle' ? dictationFeedback.value.trim() : '',
)
const attachmentFeedbackText = computed(() => {
  const stats = attachmentBatchStats.value
  if (stats) {
    const completed = stats.succeeded + stats.failed
    const remaining = Math.max(0, stats.total - completed)
    if (remaining > 0) {
      if (stats.failed > 0) {
        return `${stats.failed} ${t('failed')}, ${t('attaching')} ${formatAttachmentFileCount(remaining)}...`
      }
      return remaining === 1 ? t('Attaching file...') : `${t('Attaching')} ${remaining} ${t('files...')}`
    }
    if (stats.failed > 0) {
      if (stats.succeeded > 0) {
        return `${stats.succeeded} ${t('attached')}, ${stats.failed} ${t('failed')}.`
      }
      return stats.failed === 1 ? t('Could not attach file.') : `${t('Could not attach')} ${stats.failed} ${t('files.')}`
    }
  }
  if (pendingAttachmentCount.value <= 0) return ''
  return pendingAttachmentCount.value === 1
    ? t('Attaching file...')
    : `${t('Attaching')} ${pendingAttachmentCount.value} ${t('files...')}`
})
const dictationDurationLabel = computed(() => {
  const totalSeconds = Math.max(0, Math.floor(recordingDurationMs.value / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
})

const placeholderText = computed(() =>
  !props.activeThreadId
    ? t('Select a thread to send a message')
    : isPlanModeWaitingForModel.value
      ? t('Loading models for plan mode...')
      : isMobile.value
        ? t('Type a message...')
        : t('Type a message... (/ for commands, $ for skills, @ for files)'),
)
const hasSubmitContent = computed(() =>
  draft.value.trim().length > 0 || selectedImages.value.length > 0 || fileAttachments.value.length > 0,
)
const draftLineCount = computed(() => draft.value.split('\n').length)
const hasExpandedComposerToggle = computed(() =>
  isComposerExpanded.value || draftLineCount.value >= 6 || isDraftOverflowing.value,
)
const quotaSummaryText = computed(() => buildQuotaSummaryText(props.codexQuota ?? null))
const quotaWeeklyRefreshText = computed(() => '')
const quotaTooltipText = computed(() => buildQuotaTooltipText(props.codexQuota ?? null))
const contextUsageView = computed(() => buildContextUsageView(props.threadTokenUsage ?? null))
const contextUsageUsedPercent = computed(() => contextUsageView.value?.usedPercent ?? 0)
const contextUsagePercentLabel = computed(() => String(contextUsageUsedPercent.value))
const contextUsageButtonAriaLabel = computed(() => contextUsageView.value?.ariaLabel ?? t('Current context usage'))
const contextUsageRingStyle = computed<Record<string, string>>(() => ({
  '--context-usage-used-percent': `${contextUsageUsedPercent.value}%`,
}))

function formatPlanType(planType: string | null | undefined): string {
  if (!planType || planType === 'unknown') return ''
  if (planType === 'edu') return t('Education')
  return planType
}

function formatWindowSpan(windowMinutes: number | null): string {
  if (typeof windowMinutes !== 'number' || !Number.isFinite(windowMinutes) || windowMinutes <= 0) return ''
  if (windowMinutes % 1440 === 0) return `${windowMinutes / 1440}d`
  if (windowMinutes % 60 === 0) return `${windowMinutes / 60}h`
  return `${windowMinutes}m`
}

function formatResetTime(resetsAt: number | null): string {
  if (typeof resetsAt !== 'number' || !Number.isFinite(resetsAt)) return ''
  const resetMs = resetsAt * 1000
  const diffMs = resetMs - Date.now()
  if (diffMs <= 0) return t('resetting now')

  const totalMinutes = Math.round(diffMs / 60000)
  if (totalMinutes < 60) return t('resets in {count}m', { count: Math.max(1, totalMinutes) })

  const totalHours = Math.round(totalMinutes / 60)
  if (totalHours < 48) return t('resets in {count}h', { count: Math.max(1, totalHours) })

  const totalDays = Math.round(totalHours / 24)
  return t('resets in {count}d', { count: Math.max(1, totalDays) })
}

function formatResetDate(resetsAt: number | null): string {
  if (typeof resetsAt !== 'number' || !Number.isFinite(resetsAt)) return ''
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(resetsAt * 1000))
}

function formatResetDateCompact(resetsAt: number | null): string {
  if (typeof resetsAt !== 'number' || !Number.isFinite(resetsAt)) return ''
  const date = new Date(resetsAt * 1000)
  return `${date.getMonth() + 1}月${date.getDate()}日`
}

function pickWeeklyQuotaWindow(quota: UiRateLimitSnapshot): UiRateLimitWindow | null {
  const windows = [quota.primary, quota.secondary].filter((window): window is UiRateLimitWindow => window !== null)
  const exactWeekly = windows.find((window) => window.windowMinutes === 7 * 24 * 60)
  if (exactWeekly) return exactWeekly

  const longerWindows = windows
    .filter((window) => typeof window.windowMinutes === 'number' && window.windowMinutes >= 7 * 24 * 60)
    .sort((first, second) => (first.windowMinutes ?? 0) - (second.windowMinutes ?? 0))

  if (longerWindows[0]) return longerWindows[0]
  return quota.secondary ?? null
}

function formatWindowSummary(window: UiRateLimitWindow): string {
  const remainingPercent = Math.max(0, Math.min(100, 100 - Math.round(window.usedPercent)))
  const span = formatWindowSpan(window.windowMinutes)
  return span ? `${remainingPercent}% / ${span}` : `${remainingPercent}%`
}

function buildQuotaSummaryText(quota: UiRateLimitSnapshot | null): string {
  if (!quota) return ''

  const segments: string[] = []
  const plan = formatPlanType(quota.planType)
  if (plan) segments.push(plan)
  if (quota.primary) segments.push(formatWindowSummary(quota.primary))
  if (quota.secondary) segments.push(formatWindowSummary(quota.secondary))

  const weeklyWindow = pickWeeklyQuotaWindow(quota)
  const weeklyRefreshDate = formatResetDateCompact(weeklyWindow?.resetsAt ?? null)
  if (weeklyRefreshDate) {
    segments.push(weeklyRefreshDate)
  }

  if (segments.length === 0 && quota.credits?.unlimited) {
    segments.push(t('Unlimited credits'))
  } else if (segments.length === 0 && quota.credits?.hasCredits && quota.credits.balance) {
    segments.push(t('{count} credits', { count: quota.credits.balance }))
  }

  return segments.join(' · ')
}

function buildQuotaTooltipText(quota: UiRateLimitSnapshot | null): string {
  if (!quota) return ''

  const lines: string[] = []
  const plan = formatPlanType(quota.planType)
  if (plan) {
    lines.push(t('Plan: {plan}', { plan }))
  }

  if (quota.primary) {
    const reset = formatResetTime(quota.primary.resetsAt)
    lines.push(t('Primary window: {summary}{reset}', { summary: formatWindowSummary(quota.primary), reset: reset ? `, ${reset}` : '' }))
  }

  if (quota.secondary) {
    const reset = formatResetTime(quota.secondary.resetsAt)
    lines.push(t('Secondary window: {summary}{reset}', { summary: formatWindowSummary(quota.secondary), reset: reset ? `, ${reset}` : '' }))
  }

  if (quota.credits?.unlimited) {
    lines.push(t('Credits: unlimited'))
  } else if (quota.credits?.hasCredits && quota.credits.balance) {
    lines.push(t('Credits: {count}', { count: quota.credits.balance }))
  }

  const weeklyWindow = pickWeeklyQuotaWindow(quota)
  if (weeklyWindow) {
    const weeklyRefreshDate = formatResetDate(weeklyWindow.resetsAt)
    if (weeklyRefreshDate) {
      lines.push(t('Weekly refresh: {date}', { date: weeklyRefreshDate }))
    }
  }

  return lines.join('\n')
}

function buildQuotaWeeklyRefreshText(quota: UiRateLimitSnapshot | null): string {
  if (!quota) return ''
  const weeklyWindow = pickWeeklyQuotaWindow(quota)
  if (!weeklyWindow) return ''
  const weeklyRefreshDate = formatResetDate(weeklyWindow.resetsAt)
  return weeklyRefreshDate ? t('Weekly refresh {date}', { date: weeklyRefreshDate }) : ''
}

function formatCompactTokenCount(value: number): string {
  if (!Number.isFinite(value)) return '0'
  const absValue = Math.abs(value)
  if (absValue >= 1_000_000) {
    const compact = absValue >= 10_000_000 ? (value / 1_000_000).toFixed(0) : (value / 1_000_000).toFixed(1)
    return `${compact.replace(/\.0$/, '')}M`
  }
  if (absValue >= 1_000) {
    const compact = absValue >= 100_000 ? (value / 1_000).toFixed(0) : (value / 1_000).toFixed(1)
    return `${compact.replace(/\.0$/, '')}k`
  }
  return String(Math.round(value))
}

function formatBreakdownSummary(breakdown: UiTokenUsageBreakdown): string {
  const nonCachedInput = Math.max(0, breakdown.inputTokens - breakdown.cachedInputTokens)
  const parts = [
    `${formatCompactTokenCount(breakdown.totalTokens)} ${t('total')}`,
    `${formatCompactTokenCount(nonCachedInput)} ${t('input')}`,
  ]
  if (breakdown.cachedInputTokens > 0) {
    parts.push(`${formatCompactTokenCount(breakdown.cachedInputTokens)} ${t('cached')}`)
  }
  if (breakdown.outputTokens > 0) {
    parts.push(`${formatCompactTokenCount(breakdown.outputTokens)} ${t('output')}`)
  }
  if (breakdown.reasoningOutputTokens > 0) {
    parts.push(`${formatCompactTokenCount(breakdown.reasoningOutputTokens)} ${t('reasoning')}`)
  }
  return parts.join(' · ')
}

function buildContextUsageView(
  usage: UiThreadTokenUsage | null,
): {
    summaryText: string
    ariaLabel: string
    detailRows: Array<{ label: string; value: string }>
    usedPercent: number
    percentRemaining: number
    tone: 'healthy' | 'warning' | 'danger'
  } | null {
  if (!usage) return null

  const contextWindow = usage.modelContextWindow ?? null
  if (typeof contextWindow !== 'number' || !Number.isFinite(contextWindow) || contextWindow <= 0) return null

  const tokensInContext = Math.max(0, usage.currentContextTokens)
  const remainingTokens = Math.max(0, usage.remainingContextTokens ?? (contextWindow - tokensInContext))
  const percentRemaining = typeof usage.remainingContextPercent === 'number'
    ? Math.max(0, Math.min(100, Math.round(usage.remainingContextPercent)))
    : Math.max(0, Math.min(100, Math.round((remainingTokens / contextWindow) * 100)))
  const percentUsed = Math.max(0, Math.min(100, 100 - percentRemaining))
  const tone: 'healthy' | 'warning' | 'danger' = percentRemaining <= 15
    ? 'danger'
    : percentRemaining <= 35
      ? 'warning'
      : 'healthy'
  const usedTokenText = formatCompactTokenCount(tokensInContext)
  const windowTokenText = formatCompactTokenCount(contextWindow)
  const remainingTokenText = formatCompactTokenCount(remainingTokens)
  const summaryText = `${percentUsed}% ${t('used')} (${percentRemaining}% ${t('left')})`
  const inContextText = `${usedTokenText} / ${windowTokenText} ${t('tokens')}`
  const remainingText = `${remainingTokenText} ${t('tokens')}`
  const detailRows = [
    { label: t('Current context usage'), value: inContextText },
    { label: t('Remaining context'), value: remainingText },
    { label: t('Last turn'), value: formatBreakdownSummary(usage.last) },
    { label: t('Cumulative thread usage'), value: formatBreakdownSummary(usage.total) },
  ]

  return {
    summaryText,
    ariaLabel: `${t('Context')}: ${summaryText}`,
    detailRows,
    usedPercent: percentUsed,
    percentRemaining,
    tone,
  }
}

function onSubmit(mode: 'steer' | 'queue' = 'steer'): void {
  const text = draft.value.trim()
  if (!canSubmit.value) return
  const planCommand = parseComposerPlanCommand(text)
  if (planCommand && planCommand.prompt.length === 0) {
    emit('update:selected-collaboration-mode', isPlanModeSelected.value ? 'default' : 'plan')
    draft.value = ''
    persistDraftForThread(props.activeThreadId, getCurrentDraftPayload())
    isAttachMenuOpen.value = false
    closeComposerAutocomplete()
    closeFileMention()
    queueComposerOverflowMeasurement()
    void nextTick(() => inputRef.value?.focus())
    return
  }

  if (text) rememberPromptHistory(text)
  const submitText = planCommand?.prompt ?? text
  const shouldClarifyBeforePlanning = clarifyBeforePlanning.value
  const shouldUsePlanOverride = Boolean(planCommand) || shouldClarifyBeforePlanning
  const submittedThreadId = props.activeThreadId
  const submittedDraft = JSON.stringify(getCurrentDraftPayload())
  const awaitAcknowledgement = props.awaitSubmitAcknowledgement === true
  if (awaitAcknowledgement) awaitingSubmissionThreads.value.add(submittedThreadId)
  let acknowledged = false
  emit('submit', {
    text: submitText,
    imageUrls: selectedImages.value.map((image) => image.url),
    fileAttachments: [...fileAttachments.value],
    skills: selectedSkills.value.map((s) => ({ name: s.name, path: s.path })),
    mentions: selectedMentions.value.map((mention) => ({ ...mention })),
    mode: shouldUsePlanOverride && props.isTurnInProgress ? 'queue' : mode,
    ...(awaitAcknowledgement ? { acknowledge: (accepted: boolean) => {
      if (acknowledged) return
      acknowledged = true
      awaitingSubmissionThreads.value.delete(submittedThreadId)
      if (accepted) finishSubmittedDraft(submittedThreadId, submittedDraft)
    } } : {}),
    ...(shouldUsePlanOverride
      ? {
          collaborationModeOverride: 'plan' as const,
          ...(planCommand ? { persistCollaborationMode: true } : {}),
          ...(shouldClarifyBeforePlanning
            ? { collaborationModeDeveloperInstructions: CLARIFY_BEFORE_PLANNING_INSTRUCTIONS }
            : {}),
        }
      : {}),
  })
  if (awaitAcknowledgement) return
  finishSubmittedDraft(submittedThreadId, submittedDraft)
}

function finishSubmittedDraft(threadId: string, submittedDraft: string): void {
  if (props.activeThreadId !== threadId) {
    if (JSON.stringify(loadPersistedDraftForThread(threadId)) === submittedDraft) clearPersistedDraftForThread(threadId)
    return
  }
  if (JSON.stringify(getCurrentDraftPayload()) !== submittedDraft) return
  clarifyBeforePlanning.value = false
  clearPersistedDraftForThread(props.activeThreadId)
  clearDraftState()
  isComposerExpanded.value = false
  folderUploadGroups.value = []
  isAttachMenuOpen.value = false
  closeComposerAutocomplete()
  closeFileMention()
  if (isAndroid || isMobile.value) {
    inputRef.value?.blur()
    return
  }
  nextTick(() => inputRef.value?.focus())
}

function setActiveInProgressMode(mode: 'steer' | 'queue'): void {
  activeInProgressMode.value = mode
}

function replaceDraftState(payload: ComposerDraftPayload): void {
  draftGeneration.value += 1
  promptHistoryCursor.value = null
  isPromptHistorySearchOpen.value = false
  draft.value = payload.text
  selectedImages.value = payload.imageUrls.map((url, index) => ({
    id: `queued-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 8)}`,
    name: `Image ${index + 1}`,
    url,
  }))
  selectedSkills.value = payload.skills.map((skill) => (
    (props.skills ?? []).find((item) => item.path === skill.path)
    ?? { name: skill.name, displayName: undefined, description: '', path: skill.path }
  ))
  selectedMentions.value = (payload.mentions ?? []).map((mention) => ({ ...mention }))
  fileAttachments.value = payload.fileAttachments.map((attachment) => ({ ...attachment }))
  folderUploadGroups.value = []
  dictationFeedback.value = ''
  attachmentBatchStats.value = null
  attachmentProblem.value = ''
  pendingAttachmentCount.value = 0
  isAttachMenuOpen.value = false
  closeComposerAutocomplete()
  closeFileMention()
  attachmentSessionToken += 1
}

function clearDraftState(): void {
  replaceDraftState({
    text: '',
    imageUrls: [],
    fileAttachments: [],
    skills: [],
  })
  isComposerExpanded.value = false
}

function getDraftStorageKey(threadId: string): string {
  return `${DRAFT_STORAGE_PREFIX}${threadId}`
}

function loadPersistedDraftForThread(threadId: string): ComposerDraftPayload | null {
  if (typeof window === 'undefined') return null
  const normalizedThreadId = threadId.trim()
  if (!normalizedThreadId) return null
  try {
    const raw = window.localStorage.getItem(getDraftStorageKey(normalizedThreadId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<ComposerDraftPayload> | string
    if (typeof parsed === 'string') {
      return {
        text: parsed,
        imageUrls: [],
        fileAttachments: [],
        skills: [],
      }
    }
    return {
      text: typeof parsed.text === 'string' ? parsed.text : '',
      imageUrls: Array.isArray(parsed.imageUrls)
        ? parsed.imageUrls.filter((url): url is string => typeof url === 'string')
        : [],
      fileAttachments: Array.isArray(parsed.fileAttachments)
        ? parsed.fileAttachments.filter((attachment): attachment is FileAttachment => (
          Boolean(attachment)
          && typeof attachment.label === 'string'
          && typeof attachment.path === 'string'
          && typeof attachment.fsPath === 'string'
        ))
        : [],
      skills: Array.isArray(parsed.skills)
        ? parsed.skills.filter((skill): skill is { name: string; path: string } => (
          Boolean(skill)
          && typeof skill.name === 'string'
          && typeof skill.path === 'string'
        ))
        : [],
      mentions: Array.isArray(parsed.mentions)
        ? parsed.mentions.filter((mention): mention is UiThreadMention => (
          Boolean(mention)
          && typeof mention.name === 'string'
          && typeof mention.path === 'string'
          && mention.path.startsWith('thread://')
        ))
        : [],
    }
  } catch {
    return null
  }
}

function persistDraftForThread(threadId: string, payload: ComposerDraftPayload): void {
  if (typeof window === 'undefined') return
  const normalizedThreadId = threadId.trim()
  if (!normalizedThreadId) return
  try {
    const hasContent = payload.text.trim().length > 0
      || payload.imageUrls.length > 0
      || payload.fileAttachments.length > 0
      || payload.skills.length > 0
      || (payload.mentions?.length ?? 0) > 0
    if (hasContent) {
      window.localStorage.setItem(getDraftStorageKey(normalizedThreadId), JSON.stringify(payload))
      return
    }
    window.localStorage.removeItem(getDraftStorageKey(normalizedThreadId))
  } catch {
    // Ignore localStorage failures (quota/private mode).
  }
}

function clearPersistedDraftForThread(threadId: string): void {
  persistDraftForThread(threadId, {
    text: '',
    imageUrls: [],
    fileAttachments: [],
    skills: [],
  })
}

function getCurrentDraftPayload(): ComposerDraftPayload {
  return {
    text: draft.value,
    imageUrls: selectedImages.value.map((image) => image.url),
    fileAttachments: fileAttachments.value.map((attachment) => ({ ...attachment })),
    skills: selectedSkills.value.map((skill) => ({ name: skill.name, path: skill.path })),
    mentions: selectedMentions.value.map((mention) => ({ ...mention })),
  }
}

function onInterrupt(): void {
  emit('interrupt')
}

function updateComposerOverflowState(): void {
  const input = inputRef.value
  if (!input) {
    isDraftOverflowing.value = false
    return
  }
  if (isComposerExpanded.value) {
    input.style.height = ''
    input.style.overflowY = 'auto'
    isDraftOverflowing.value = false
    return
  }

  input.style.height = 'auto'
  const computedStyle = window.getComputedStyle(input)
  const minHeight = Number.parseFloat(computedStyle.minHeight)
  const maxHeight = Number.parseFloat(computedStyle.maxHeight)
  const contentHeight = input.scrollHeight
  const boundedMinHeight = Number.isFinite(minHeight) ? minHeight : contentHeight
  const boundedMaxHeight = Number.isFinite(maxHeight) ? maxHeight : contentHeight
  const nextHeight = Math.min(Math.max(contentHeight, boundedMinHeight), boundedMaxHeight)
  const isOverflowing = contentHeight > nextHeight + 2

  input.style.height = `${nextHeight}px`
  input.style.overflowY = isOverflowing ? 'auto' : 'hidden'
  isDraftOverflowing.value = isOverflowing
}

function queueComposerOverflowMeasurement(): void {
  if (composerOverflowMeasurementQueued) return
  composerOverflowMeasurementQueued = true
  void nextTick(() => {
    composerOverflowMeasurementQueued = false
    updateComposerOverflowState()
  })
}

function toggleComposerExpanded(): void {
  if (isInteractionDisabled.value) return
  isComposerExpanded.value = !isComposerExpanded.value
  queueComposerOverflowMeasurement()
  void nextTick(() => inputRef.value?.focus())
}

function onModelSelect(value: string): void {
  emit('update:selected-model', value)
}

function toggleCollaborationMode(): void {
  emit('update:selected-collaboration-mode', isPlanModeSelected.value ? 'default' : 'plan')
}

function toggleClarifyBeforePlanning(): void {
  if (isComposerConfigDisabled.value) return
  clarifyBeforePlanning.value = !clarifyBeforePlanning.value
  isAttachMenuOpen.value = false
  void nextTick(() => inputRef.value?.focus())
}

function onReasoningEffortSelect(value: string): void {
  emit('update:selected-reasoning-effort', value as ReasoningEffort)
}

function onToggleSpeedMode(): void {
  if (isSpeedToggleDisabled.value) return
  if (props.selectedSpeedMode !== 'fast' && !isFastModeSupported.value) return
  emit('update:selected-speed-mode', props.selectedSpeedMode === 'fast' ? 'standard' : 'fast')
}

function isCodexPermissionMode(value: string): value is CodexPermissionMode {
  return value === 'request-approval' || value === 'auto-approve' || value === 'full-access'
}

function onPermissionModeSelect(value: string): void {
  if (!isCodexPermissionMode(value)) return
  const mode = value
  if (isPermissionModeDisabled.value || props.selectedCodexPermissionMode === mode) return
  emit('update:selected-codex-permission-mode', mode)
}

function onDictationToggle(): void {
  if (!props.dictationClickToToggle) return
  if (dictationFeedback.value) {
    dictationFeedback.value = ''
  }
  toggleRecording()
}

function onDictationPressStart(event: PointerEvent): void {
  if (props.dictationClickToToggle) return
  event.preventDefault()
  if (isHoldPressActive) return
  isHoldPressActive = true
  const target = event.currentTarget as HTMLElement | null
  if (target) {
    try {
      target.setPointerCapture(event.pointerId)
    } catch {
      // Ignore if pointer cannot be captured in the current environment.
    }
  }
  if (dictationFeedback.value) {
    dictationFeedback.value = ''
  }
  window.addEventListener('pointerup', onDictationPressEnd)
  window.addEventListener('pointercancel', onDictationPressEnd)
  window.addEventListener('blur', onDictationPressEnd)
  void startRecording()
}

function onDictationPressEnd(): void {
  if (props.dictationClickToToggle) return
  if (!isHoldPressActive) return
  isHoldPressActive = false
  window.removeEventListener('pointerup', onDictationPressEnd)
  window.removeEventListener('pointercancel', onDictationPressEnd)
  window.removeEventListener('blur', onDictationPressEnd)
  stopRecording()
}

function positionAttachMenu(): void {
  const root = attachMenuRootRef.value, menu = attachMenuRef.value
  if (!isAttachMenuOpen.value || !root || !menu) return
  const viewport = window.visualViewport
  const leftEdge = viewport?.offsetLeft ?? 0, topEdge = viewport?.offsetTop ?? 0
  const width = viewport?.width ?? window.innerWidth, height = viewport?.height ?? window.innerHeight
  const mobile = width < 768, padding = 16, gap = 8
  const anchor = (mobile ? root.closest('.thread-composer-shell') : root)?.getBoundingClientRect()
  if (!anchor) return
  const preferredWidth = isAttachFileSearchOpen.value ? (mobile ? 320 : 704) : (mobile ? 420 : 360)
  const menuWidth = Math.max(0, Math.min(preferredWidth, width - padding * 2))
  const aboveComposer = Math.min(anchor.top - gap, topEdge + height - padding)
  // When a keyboard leaves too little room above the composer, keep the menu usable in the visible viewport.
  const bottom = aboveComposer - topEdge - padding >= 160 ? aboveComposer : topEdge + height - padding
  const maxHeight = Math.max(0, bottom - topEdge - padding)
  const menuHeight = Math.min(menu.scrollHeight + 2, maxHeight)
  const left = mobile ? leftEdge + (width - menuWidth) / 2
    : Math.max(leftEdge + padding, Math.min(anchor.left, leftEdge + width - menuWidth - padding))
  attachMenuStyle.value = {
    position: 'fixed', left: `${left}px`, top: `${bottom - menuHeight}px`, bottom: 'auto',
    width: `${menuWidth}px`, minWidth: '0', maxWidth: `${width - padding * 2}px`, maxHeight: `${maxHeight}px`,
  }
}

function scheduleAttachMenuPosition(): void {
  if (attachMenuFrame || !isAttachMenuOpen.value) return
  attachMenuFrame = window.requestAnimationFrame(() => { attachMenuFrame = 0; positionAttachMenu() })
}

function onAttachMenuEscape(event: KeyboardEvent): void {
  if (!isAttachMenuOpen.value || event.key !== 'Escape' || event.defaultPrevented) return
  // A teleported child picker owns Escape until it closes.
  if (attachMenuRef.value?.querySelector('[aria-expanded="true"]')) return
  event.preventDefault()
  closeAttachMenu()
  attachMenuRootRef.value?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true })
}

function removeAttachMenuLayout(): void {
  attachMenuObserver?.disconnect()
  attachMenuObserver = null
  window.cancelAnimationFrame(attachMenuFrame)
  attachMenuFrame = 0
  window.removeEventListener('resize', scheduleAttachMenuPosition)
  window.removeEventListener('scroll', scheduleAttachMenuPosition, true)
  window.removeEventListener('keydown', onAttachMenuEscape)
  window.visualViewport?.removeEventListener('resize', scheduleAttachMenuPosition)
  window.visualViewport?.removeEventListener('scroll', scheduleAttachMenuPosition)
}

watch(isAttachMenuOpen, async (open) => {
  removeAttachMenuLayout()
  if (!open) {
    resetAttachFileSearch()
    return
  }
  await nextTick()
  if (!isAttachMenuOpen.value || !attachMenuRef.value) return
  positionAttachMenu()
  attachMenuObserver = new ResizeObserver(scheduleAttachMenuPosition)
  attachMenuObserver.observe(attachMenuRef.value)
  const shell = attachMenuRootRef.value?.closest('.thread-composer-shell')
  if (shell) attachMenuObserver.observe(shell)
  window.addEventListener('resize', scheduleAttachMenuPosition)
  window.addEventListener('scroll', scheduleAttachMenuPosition, true)
  window.addEventListener('keydown', onAttachMenuEscape)
  window.visualViewport?.addEventListener('resize', scheduleAttachMenuPosition)
  window.visualViewport?.addEventListener('scroll', scheduleAttachMenuPosition)
})

watch(isAttachFileSearchOpen, scheduleAttachMenuPosition)

function toggleAttachMenu(): void {
  if (isInteractionDisabled.value) return
  if (isAttachMenuOpen.value) {
    closeAttachMenu()
  } else {
    isAttachMenuOpen.value = true
  }
}

function resetAttachFileSearch(): void {
  attachFileSearchToken += 1
  if (attachFileSearchDebounceTimer) {
    clearTimeout(attachFileSearchDebounceTimer)
    attachFileSearchDebounceTimer = null
  }
  isAttachFileSearchOpen.value = false
  attachFileSearchQuery.value = ''
  attachFileSearchSuggestions.value = []
  isAttachFileSearchLoading.value = false
  attachFileSearchError.value = false
  attachFileSearchHighlightedIndex.value = 0
}

function closeAttachMenu(): void {
  isAttachMenuOpen.value = false
  resetAttachFileSearch()
}

function openAttachFileSearch(): void {
  if (isInteractionDisabled.value) return
  closeFileMention()
  isAttachFileSearchOpen.value = true
  void nextTick(() => attachFileSearchInputRef.value?.focus())
}

function closeAttachFileSearch(): void {
  resetAttachFileSearch()
  void nextTick(() => attachMenuRef.value?.querySelector<HTMLButtonElement>('.thread-composer-attach-item')?.focus())
}

function queueAttachFileSearch(): void {
  const token = ++attachFileSearchToken
  if (attachFileSearchDebounceTimer) {
    clearTimeout(attachFileSearchDebounceTimer)
    attachFileSearchDebounceTimer = null
  }
  const cwd = props.cwd?.trim() ?? ''
  const query = attachFileSearchQuery.value.trim()
  attachFileSearchSuggestions.value = []
  attachFileSearchHighlightedIndex.value = 0
  attachFileSearchError.value = false
  if (!isAttachFileSearchOpen.value || !cwd || !query) {
    isAttachFileSearchLoading.value = false
    return
  }
  isAttachFileSearchLoading.value = true
  attachFileSearchDebounceTimer = setTimeout(() => {
    void searchComposerFiles(cwd, query, 20)
      .then((rows) => {
        if (!isAttachFileSearchOpen.value || token !== attachFileSearchToken) return
        attachFileSearchSuggestions.value = rows
      })
      .catch(() => {
        if (!isAttachFileSearchOpen.value || token !== attachFileSearchToken) return
        attachFileSearchError.value = true
      })
      .finally(() => {
        if (token === attachFileSearchToken) isAttachFileSearchLoading.value = false
      })
  }, 180)
}

function onAttachFileSearchKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.preventDefault()
    closeAttachFileSearch()
    return
  }
  const size = attachSearchResults.value.length
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    if (size > 0) {
      const direction = event.key === 'ArrowDown' ? 1 : -1
      attachFileSearchHighlightedIndex.value = (attachFileSearchHighlightedIndex.value + direction + size) % size
      void nextTick(() => {
        attachMenuRef.value
          ?.querySelector<HTMLElement>('.thread-composer-attach-search-result.is-active')
          ?.scrollIntoView({ block: 'nearest' })
      })
    }
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    const selected = attachSearchResults.value[attachFileSearchHighlightedIndex.value]
    if (selected) selectAttachSearchResult(selected)
  }
}

function selectAttachSearchResult(result: AttachSearchResult): void {
  if (result.kind === 'chat') {
    if (!selectedMentions.value.some((mention) => mention.path === result.path)) {
      selectedMentions.value = [...selectedMentions.value, { name: result.name, path: result.path }]
    }
  } else {
    addFileAttachment(result.path)
  }
  closeAttachMenu()
  void nextTick(() => inputRef.value?.focus())
}

function removeChatMention(path: string): void {
  selectedMentions.value = selectedMentions.value.filter((mention) => mention.path !== path)
}

function triggerPhotoLibrary(): void {
  photoLibraryInputRef.value?.click()
}

function triggerCameraCapture(): void {
  cameraCaptureInputRef.value?.click()
}

function triggerFolderPicker(): void {
  folderPickerInputRef.value?.click()
}

function openImageModal(imageUrl: string): void {
  const normalized = imageUrl.trim()
  if (!normalized) return
  modalImageUrl.value = normalized
}

function closeImageModal(): void {
  modalImageUrl.value = ''
}

function removeImage(id: string): void {
  selectedImages.value = selectedImages.value.filter((image) => image.id !== id)
}

function removeSkill(path: string): void {
  selectedSkills.value = selectedSkills.value.filter((s) => s.path !== path)
}

function skillMarkdownPath(path: string): string {
  const trimmed = path.trim()
  if (!trimmed) return ''
  return trimmed.endsWith('/SKILL.md') ? trimmed : `${trimmed.replace(/\/+$/, '')}/SKILL.md`
}

function openSkillMarkdown(skill: SkillItem): void {
  const markdownPath = skillMarkdownPath(skill.path)
  if (!markdownPath || typeof window === 'undefined') return
  window.open(`/codex-local-browse${encodeURI(markdownPath)}`, '_blank', 'noopener,noreferrer')
}

function removeFileAttachment(fsPath: string): void {
  fileAttachments.value = fileAttachments.value.filter((a) => a.fsPath !== fsPath)
}

function removeFolderAttachment(groupId: string): void {
  const group = folderUploadGroups.value.find((item) => item.id === groupId)
  if (!group) return
  const toRemove = new Set(group.filePaths)
  fileAttachments.value = fileAttachments.value.filter((a) => !toRemove.has(a.fsPath))
  folderUploadGroups.value = folderUploadGroups.value.filter((item) => item.id !== groupId)
}

function getFolderUploadPercent(group: FolderUploadGroup): number {
  if (group.total <= 0) return 0
  return Math.round((group.processed / group.total) * 100)
}

function addFileAttachment(filePath: string, customLabel?: string): void {
  const normalized = filePath.replace(/\\/g, '/')
  if (fileAttachments.value.some((a) => a.fsPath === normalized)) return
  const parts = normalized.split('/').filter(Boolean)
  const label = customLabel?.trim() || parts[parts.length - 1] || normalized
  fileAttachments.value = [...fileAttachments.value, { label, path: normalized, fsPath: normalized }]
}

function isImageFile(file: File): boolean {
  if (file.type.startsWith('image/')) return true
  return /\.(png|jpe?g|gif|webp)$/i.test(file.name)
}

function normalizeSelectedFiles(files: FileList | File[] | null | undefined): File[] {
  if (!files) return []
  return Array.from(files)
}

function formatAttachmentFileCount(count: number): string {
  return count === 1 ? '1 file' : `${count} files`
}

function beginAttachmentWork(sessionToken: number): boolean {
  if (sessionToken !== attachmentSessionToken) return false
  pendingAttachmentCount.value += 1
  return true
}

function finishAttachmentWork(sessionToken: number): void {
  if (sessionToken !== attachmentSessionToken) return
  pendingAttachmentCount.value = Math.max(0, pendingAttachmentCount.value - 1)
}

function beginAttachmentBatch(total: number): void {
  if (total <= 0) return
  const current = attachmentBatchStats.value
  const completed = current ? current.succeeded + current.failed : 0
  if (!current || completed >= current.total) {
    attachmentProblem.value = ''
    attachmentBatchStats.value = { total, succeeded: 0, failed: 0 }
    return
  }
  attachmentBatchStats.value = {
    ...current,
    total: current.total + total,
  }
}

function recordAttachmentBatchResult(result: 'success' | 'failure'): void {
  const current = attachmentBatchStats.value
  if (!current) return
  attachmentBatchStats.value = {
    ...current,
    succeeded: current.succeeded + (result === 'success' ? 1 : 0),
    failed: current.failed + (result === 'failure' ? 1 : 0),
  }
}

function createAttachmentId(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

function createPastedImageName(file: File): string {
  const now = new Date()
  const timestamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0'),
    String(now.getSeconds()).padStart(2, '0'),
  ].join('-')
  const ext = file.type.startsWith('image/')
    ? file.type.slice('image/'.length).replace(/[^a-z0-9]+/gi, '') || 'png'
    : 'png'
  return `pasted-image-${timestamp}.${ext}`
}

function createPastedTextFileName(): string {
  const now = new Date()
  const timestamp = [
    now.getFullYear(),
    String(now.getMonth() + 1).padStart(2, '0'),
    String(now.getDate()).padStart(2, '0'),
    String(now.getHours()).padStart(2, '0'),
    String(now.getMinutes()).padStart(2, '0'),
    String(now.getSeconds()).padStart(2, '0'),
  ].join('-')
  return `pasted-text-${timestamp}.txt`
}

function ensureFileName(file: File): File {
  if (file.name.trim()) return file
  return new File([file], createPastedImageName(file), {
    type: file.type || 'image/png',
    lastModified: Date.now(),
  })
}

function noteUploadRejection(error: unknown, file: File): void {
  if (!(error instanceof CodexApiError) || error.status !== 413) return
  attachmentProblem.value = t('Upload rejected (HTTP 413): {name} ({size} MiB) was not attached. Choose a smaller file or use “Add smaller images” for JPEG/PNG. If it persists, check the upload proxy limit.', {
    name: file.name, size: (file.size / (1024 * 1024)).toFixed(2),
  })
}

async function attachImageFile(file: File, sessionToken: number, smaller = false): Promise<void> {
  if (!beginAttachmentWork(sessionToken)) return
  let upload = file
  try {
    upload = ensureFileName(file)
    if (smaller) {
      try {
        upload = await makeSmallerImage(upload)
      } catch {
        if (sessionToken === attachmentSessionToken) {
          recordAttachmentBatchResult('failure')
          attachmentProblem.value = t('Could not create a smaller JPEG copy of {name}. Nothing was uploaded for this file.', { name: upload.name })
        }
        return
      }
      if (sessionToken !== attachmentSessionToken) return
    }
    const serverPath = await uploadFile(upload)
    if (sessionToken !== attachmentSessionToken) return
    if (!serverPath) {
      recordAttachmentBatchResult('failure')
      return
    }
    selectedImages.value = [
      ...selectedImages.value,
      {
        id: createAttachmentId(),
        name: upload.name,
        url: `/codex-local-image?path=${encodeURIComponent(serverPath)}`,
      },
    ]
    recordAttachmentBatchResult('success')
  } catch (error) {
    if (sessionToken === attachmentSessionToken) {
      recordAttachmentBatchResult('failure')
      noteUploadRejection(error, upload)
    }
  } finally {
    finishAttachmentWork(sessionToken)
  }
}

async function attachUploadedFile(file: File, sessionToken: number): Promise<void> {
  if (!beginAttachmentWork(sessionToken)) return
  try {
    const serverPath = await uploadFile(file)
    if (sessionToken !== attachmentSessionToken) return
    if (!serverPath) {
      recordAttachmentBatchResult('failure')
      return
    }
    addFileAttachment(serverPath)
    recordAttachmentBatchResult('success')
  } catch (error) {
    if (sessionToken === attachmentSessionToken) {
      recordAttachmentBatchResult('failure')
      noteUploadRejection(error, file)
    }
  } finally {
    finishAttachmentWork(sessionToken)
  }
}

function attachIncomingFiles(files: FileList | File[] | null | undefined): void {
  const normalizedFiles = normalizeSelectedFiles(files)
  if (normalizedFiles.length === 0) return
  beginAttachmentBatch(normalizedFiles.length)
  isAttachMenuOpen.value = false
  closeFileMention()
  const sessionToken = attachmentSessionToken
  for (const file of normalizedFiles) {
    if (isImageFile(file)) {
      void attachImageFile(file, sessionToken)
    } else {
      void attachUploadedFile(file, sessionToken)
    }
  }
}

function resetDragState(): void {
  dragDepth = 0
  isDragActive.value = false
}

function hasFilePayload(dataTransfer: DataTransfer | null): boolean {
  if (!dataTransfer) return false
  return Array.from(dataTransfer.types ?? []).includes('Files')
}

async function addFolderFiles(files: FileList | null): Promise<void> {
  if (!files || files.length === 0) return
  attachmentProblem.value = ''
  const generation = draftGeneration.value
  const rows = Array.from(files)
  const firstRelativePath = (rows[0] as File & { webkitRelativePath?: string }).webkitRelativePath || rows[0].name
  const folderName = firstRelativePath.split('/').filter(Boolean)[0] || 'Folder'
  const groupId = `${Date.now()}-${Math.random().toString(36).slice(2)}`
  folderUploadGroups.value = [
    ...folderUploadGroups.value,
    {
      id: groupId,
      name: folderName,
      total: rows.length,
      processed: 0,
      filePaths: [],
      isUploading: true,
    },
  ]

  const updateGroup = (updater: (group: FolderUploadGroup) => FolderUploadGroup): void => {
    if (generation !== draftGeneration.value) return
    folderUploadGroups.value = folderUploadGroups.value.map((group) => (
      group.id === groupId ? updater(group) : group
    ))
  }

  for (const file of rows) {
    try {
      const serverPath = await uploadFile(file)
      if (generation !== draftGeneration.value) return
      if (serverPath) {
        const relativePath = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name
        addFileAttachment(serverPath, relativePath)
        updateGroup((group) => ({
          ...group,
          processed: group.processed + 1,
          filePaths: [...group.filePaths, serverPath],
        }))
        continue
      }
      updateGroup((group) => ({ ...group, processed: group.processed + 1 }))
    } catch (error) {
      if (generation === draftGeneration.value) noteUploadRejection(error, file)
      updateGroup((group) => ({ ...group, processed: group.processed + 1 }))
    }
  }

  updateGroup((group) => ({ ...group, isUploading: false }))
}

function clearInputValue(inputRefEl: HTMLInputElement | null): void {
  if (inputRefEl) inputRefEl.value = ''
}

function onPhotoLibraryChange(event: Event): void {
  const input = event.target as HTMLInputElement | null
  attachIncomingFiles(input?.files ?? null)
  clearInputValue(input)
  isAttachMenuOpen.value = false
}

async function onSmallerImageChange(event: Event): Promise<void> {
  const input = event.target as HTMLInputElement | null
  const files = normalizeSelectedFiles(input?.files)
  clearInputValue(input)
  if (!files.length) return
  isAttachMenuOpen.value = false
  beginAttachmentBatch(files.length)
  const sessionToken = attachmentSessionToken
  for (const file of files) {
    if (sessionToken !== attachmentSessionToken) return
    await attachImageFile(file, sessionToken, true)
  }
}

function onCameraCaptureChange(event: Event): void {
  const input = event.target as HTMLInputElement | null
  attachIncomingFiles(input?.files ?? null)
  clearInputValue(input)
  isAttachMenuOpen.value = false
}

function onFolderPickerChange(event: Event): void {
  const input = event.target as HTMLInputElement | null
  void addFolderFiles(input?.files ?? null)
  clearInputValue(input)
  isAttachMenuOpen.value = false
}

function onInputDragEnter(event: DragEvent): void {
  if (isInteractionDisabled.value || !hasFilePayload(event.dataTransfer)) return
  event.preventDefault()
  dragDepth += 1
  isDragActive.value = true
}

function onInputDragOver(event: DragEvent): void {
  if (isInteractionDisabled.value || !hasFilePayload(event.dataTransfer)) return
  event.preventDefault()
  if (event.dataTransfer) {
    event.dataTransfer.dropEffect = 'copy'
  }
  isDragActive.value = true
}

function onInputDragLeave(event: DragEvent): void {
  if (!isDragActive.value) return
  event.preventDefault()
  dragDepth = Math.max(0, dragDepth - 1)
  if (dragDepth === 0) {
    resetDragState()
  }
}

function onInputDrop(event: DragEvent): void {
  if (isInteractionDisabled.value || !hasFilePayload(event.dataTransfer)) return
  event.preventDefault()
  resetDragState()
  attachIncomingFiles(event.dataTransfer?.files ?? null)
}

function onWindowDragCleanup(): void {
  if (!isDragActive.value && dragDepth === 0) return
  resetDragState()
}

function onInputPaste(event: ClipboardEvent): void {
  if (isInteractionDisabled.value) return
  const plainText = event.clipboardData?.getData('text/plain') ?? ''
  if (plainText.length >= PASTED_TEXT_FILE_THRESHOLD) {
    event.preventDefault()
    const textFile = new File([plainText], createPastedTextFileName(), {
      type: 'text/plain',
      lastModified: Date.now(),
    })
    attachIncomingFiles([textFile])
    return
  }
  const items = Array.from(event.clipboardData?.items ?? [])
  if (items.length === 0) return
  const hasPlainText = plainText.length > 0
  const imageFiles = items
    .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
    .map((item) => item.getAsFile())
    .filter((file): file is File => file instanceof File)
  if (imageFiles.length === 0) return
  if (!hasPlainText) {
    event.preventDefault()
  }
  attachIncomingFiles(imageFiles)
}

function getPromptHistoryStorage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

function rememberPromptHistory(prompt: string): void {
  const next = appendPromptHistory(promptHistory.value, prompt)
  promptHistory.value = next
  writePromptHistory(getPromptHistoryStorage(), next)
  promptHistoryCursor.value = null
}

function promptHistoryPreview(prompt: string): string {
  const normalized = prompt.replace(/\s+/gu, ' ').trim()
  return normalized.length > 240 ? `${normalized.slice(0, 240)}…` : normalized
}

function closePromptHistorySearch(): void {
  isPromptHistorySearchOpen.value = false
  promptHistoryQuery.value = ''
  promptHistoryHighlightedIndex.value = 0
}

function openPromptHistorySearch(): void {
  if (isInteractionDisabled.value) return
  const storage = getPromptHistoryStorage()
  if (storage) promptHistory.value = readPromptHistory(storage)
  closeComposerAutocomplete()
  closeFileMention()
  promptHistoryCursor.value = null
  promptHistoryQuery.value = ''
  promptHistoryHighlightedIndex.value = 0
  isPromptHistorySearchOpen.value = true
  void nextTick(() => promptHistorySearchInputRef.value?.focus())
}

function selectPromptHistoryResult(prompt: string): void {
  draft.value = prompt
  promptHistoryCursor.value = null
  closePromptHistorySearch()
  queueComposerOverflowMeasurement()
  void nextTick(() => {
    const input = inputRef.value
    input?.focus()
    input?.setSelectionRange(prompt.length, prompt.length)
  })
}

function onPromptHistorySearchKeydown(event: KeyboardEvent): void {
  if (event.ctrlKey && !event.metaKey && event.key.toLowerCase() === 'r') {
    event.preventDefault()
    return
  }
  if (event.key === 'Escape') {
    event.preventDefault()
    closePromptHistorySearch()
    void nextTick(() => inputRef.value?.focus())
    return
  }
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    const size = promptHistoryResults.value.length
    if (size === 0) return
    const direction = event.key === 'ArrowDown' ? 1 : -1
    promptHistoryHighlightedIndex.value = (promptHistoryHighlightedIndex.value + direction + size) % size
    void nextTick(() => promptHistorySearchInputRef.value?.parentElement
      ?.querySelector<HTMLElement>('.thread-composer-prompt-history-row.is-active')
      ?.scrollIntoView({ block: 'nearest' }))
    return
  }
  if (event.key === 'Enter') {
    event.preventDefault()
    const prompt = promptHistoryResults.value[promptHistoryHighlightedIndex.value]
    if (prompt) selectPromptHistoryResult(prompt)
  }
}

function navigatePromptHistory(direction: -1 | 1): boolean {
  const history = promptHistory.value
  if (history.length === 0) return false
  if (promptHistoryCursor.value === null) {
    if (direction > 0) return false
    const input = inputRef.value
    if (!input || input.selectionStart !== input.selectionEnd) return false
    if (draft.value.slice(0, input.selectionStart).includes('\n')) return false
    draftBeforePromptHistory = draft.value
    promptHistoryCursor.value = history.length - 1
  } else if (direction < 0) {
    promptHistoryCursor.value = Math.max(0, promptHistoryCursor.value - 1)
  } else if (promptHistoryCursor.value < history.length - 1) {
    promptHistoryCursor.value += 1
  } else {
    promptHistoryCursor.value = null
  }
  draft.value = promptHistoryCursor.value === null ? draftBeforePromptHistory : history[promptHistoryCursor.value] ?? ''
  queueComposerOverflowMeasurement()
  void nextTick(() => inputRef.value?.setSelectionRange(draft.value.length, draft.value.length))
  return true
}

function onInputChange(): void {
  promptHistoryCursor.value = null
  if (isPromptHistorySearchOpen.value) closePromptHistorySearch()
  if (dictationFeedback.value) {
    dictationFeedback.value = ''
  }
  queueComposerOverflowMeasurement()
  updateComposerAutocompleteState()
  if (isComposerAutocompleteOpen.value) {
    closeFileMention()
    return
  }
  updateFileMentionState()
}

function onInputKeydown(event: KeyboardEvent): void {
  if (!isInteractionDisabled.value && props.activeThreadId !== '__new-thread__' && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'o') {
    event.preventDefault()
    emit('copy-last-response')
    return
  }
  if (!isInteractionDisabled.value && event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'r') {
    event.preventDefault()
    openPromptHistorySearch()
    return
  }
  if (isComposerAutocompleteOpen.value) {
    if (event.key === 'Escape') {
      event.preventDefault()
      closeComposerAutocomplete()
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      moveComposerAutocompleteHighlight(1)
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      moveComposerAutocompleteHighlight(-1)
      return
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault()
      const selected = composerAutocompleteOptions.value[composerAutocompleteHighlightedIndex.value]
      if (selected) applyComposerAutocompleteOption(selected)
      else closeComposerAutocomplete()
      return
    }
  }

  if (isFileMentionOpen.value) {
    if (event.key === 'Escape') {
      event.preventDefault()
      closeFileMention()
      return
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      if (fileMentionSuggestions.value.length > 0) {
        fileMentionHighlightedIndex.value =
          (fileMentionHighlightedIndex.value + 1) % fileMentionSuggestions.value.length
      }
      return
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault()
      if (fileMentionSuggestions.value.length > 0) {
        const size = fileMentionSuggestions.value.length
        fileMentionHighlightedIndex.value = (fileMentionHighlightedIndex.value + size - 1) % size
      }
      return
    }
    if (event.key === 'Enter' || event.key === 'Tab') {
      event.preventDefault()
      const selected = fileMentionSuggestions.value[fileMentionHighlightedIndex.value]
      if (selected) {
        applyFileMention(selected)
      } else {
        closeFileMention()
      }
      return
    }
  }

  if (!event.ctrlKey && !event.metaKey && !event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
    if (navigatePromptHistory(event.key === 'ArrowUp' ? -1 : 1)) {
      event.preventDefault()
      return
    }
  }

  const shouldSend = props.sendWithEnter !== false
    ? event.key === 'Enter' && !event.shiftKey
    : event.key === 'Enter' && (event.metaKey || event.ctrlKey)
  if (shouldSend) {
    event.preventDefault()
    onSubmit(props.isTurnInProgress ? activeInProgressMode.value : 'steer')
    return
  }
}

function closeComposerAutocomplete(): void {
  activeComposerAutocomplete.value = null
  composerAutocompleteHighlightedIndex.value = 0
}

function updateComposerAutocompleteState(): void {
  const input = inputRef.value
  if (!input) {
    closeComposerAutocomplete()
    return
  }
  const cursor = input.selectionStart ?? draft.value.length
  const nextMatch = findComposerAutocompleteMatch(draft.value, cursor)
  const previous = activeComposerAutocomplete.value
  if (
    !previous
    || !nextMatch
    || previous.trigger !== nextMatch.trigger
    || previous.query !== nextMatch.query
    || previous.start !== nextMatch.start
  ) {
    composerAutocompleteHighlightedIndex.value = 0
  }
  activeComposerAutocomplete.value = nextMatch
}

function moveComposerAutocompleteHighlight(delta: number): void {
  const size = composerAutocompleteOptions.value.length
  if (size === 0) return
  composerAutocompleteHighlightedIndex.value =
    (composerAutocompleteHighlightedIndex.value + delta + size) % size
  void nextTick(() => {
    composerAutocompleteRootRef.value
      ?.querySelector<HTMLElement>('.thread-composer-autocomplete-row.is-active')
      ?.scrollIntoView({ block: 'nearest' })
  })
}

function applyComposerAutocompleteOption(option: ComposerAutocompleteOption): void {
  const active = activeComposerAutocomplete.value
  if (!active) return

  let replacement = ''
  if (option.kind === 'command' && option.command) {
    replacement = buildSlashCommandInsertion(option.command)
  } else if (option.kind === 'skill' && option.skill) {
    const selectedSkill = option.skill
    if (!selectedSkills.value.some((skill) => skill.path === selectedSkill.path)) {
      selectedSkills.value = [...selectedSkills.value, selectedSkill]
    }
  } else {
    return
  }

  const nextDraft = replaceComposerAutocompleteMatch(draft.value, active, replacement)
  draft.value = nextDraft.text
  closeComposerAutocomplete()
  queueComposerOverflowMeasurement()
  void nextTick(() => {
    const input = inputRef.value
    if (!input) return
    input.focus()
    input.setSelectionRange(nextDraft.cursor, nextDraft.cursor)
  })
}

function closeFileMention(): void {
  isFileMentionOpen.value = false
  mentionStartIndex.value = null
  mentionQuery.value = ''
  fileMentionSuggestions.value = []
  fileMentionHighlightedIndex.value = 0
}

function updateFileMentionState(): void {
  const input = inputRef.value
  if (!input) {
    closeFileMention()
    return
  }
  const cursor = input.selectionStart ?? draft.value.length
  const beforeCursor = draft.value.slice(0, cursor)
  const match = beforeCursor.match(/(^|\s)(@[^\s@]*)$/)
  if (!match) {
    closeFileMention()
    return
  }

  const mentionToken = match[2] ?? ''
  const mentionOffset = mentionToken.length
  const startIndex = cursor - mentionOffset
  mentionStartIndex.value = startIndex
  mentionQuery.value = mentionToken.slice(1)
  isFileMentionOpen.value = true
  void queueFileMentionSearch()
}

async function queueFileMentionSearch(): Promise<void> {
  if (!isFileMentionOpen.value) return
  const cwd = (props.cwd ?? '').trim()
  if (!cwd) {
    fileMentionSuggestions.value = []
    return
  }
  if (fileMentionDebounceTimer) {
    clearTimeout(fileMentionDebounceTimer)
  }
  const token = ++fileMentionSearchToken
  fileMentionDebounceTimer = setTimeout(async () => {
    try {
      const rows = await searchComposerFiles(cwd, mentionQuery.value, 20)
      if (!isFileMentionOpen.value || token !== fileMentionSearchToken) return
      fileMentionSuggestions.value = rows
      fileMentionHighlightedIndex.value = 0
    } catch {
      if (!isFileMentionOpen.value || token !== fileMentionSearchToken) return
      fileMentionSuggestions.value = []
    }
  }, 120)
}

function applyFileMention(suggestion: ComposerFileSuggestion): void {
  const input = inputRef.value
  const start = mentionStartIndex.value
  if (start !== null && input) {
    const cursor = input.selectionStart ?? draft.value.length
    draft.value = `${draft.value.slice(0, start)}${draft.value.slice(cursor)}`.trimEnd()
  }
  addFileAttachment(suggestion.path)
  closeFileMention()
  nextTick(() => input?.focus())
}

function hydrateDraft(payload: ComposerDraftPayload): void {
  cancelDictation()
  replaceDraftState(payload)
  void nextTick(() => {
    inputRef.value?.focus()
    updateComposerOverflowState()
  })
}

function appendTextToDraft(text: string): void {
  const nextText = text.trim()
  if (!nextText) return
  cancelDictation()
  if (draft.value.trim().length > 0) {
    draft.value = `${draft.value.trimEnd()}\n${nextText}`
  } else {
    draft.value = nextText
  }
  nextTick(() => inputRef.value?.focus())
}

async function reloadPrompts(): Promise<void> {
  savedPrompts.value = await getComposerPrompts()
}

function promptOptionValue(path: string): string {
  return `${PROMPT_OPTION_PREFIX}${path}`
}

function promptPathFromOptionValue(value: string): string | null {
  return value.startsWith(PROMPT_OPTION_PREFIX) ? value.slice(PROMPT_OPTION_PREFIX.length) : null
}

async function onCreatePrompt(): Promise<void> {
  const name = window.prompt(t('Prompt name'))?.trim() ?? ''
  if (!name) return
  const content = window.prompt(t('Prompt content')) ?? ''
  if (!content.trim()) return
  const created = await createComposerPrompt(name, content)
  if (!created) return
  await reloadPrompts()
  appendTextToDraft(created.content)
}

async function onRemovePrompt(path: string): Promise<void> {
  const promptPath = promptPathFromOptionValue(path) ?? path
  const target = savedPrompts.value.find((prompt) => prompt.path === promptPath)
  const confirmed = window.confirm(target ? `${t('Remove prompt')} "${target.name}"?` : t('Remove prompt'))
  if (!confirmed) return
  const removed = await removeComposerPrompt(promptPath)
  if (!removed) return
  await reloadPrompts()
}

function onPromptDropdownToggle(path: string): void {
  const prompt = savedPrompts.value.find((entry) => entry.path === path)
  if (!prompt) return
  appendTextToDraft(prompt.content)
}

function getMentionFileName(path: string): string {
  const idx = path.lastIndexOf('/')
  if (idx < 0) return path
  return path.slice(idx + 1)
}

function getMentionDirName(path: string): string {
  const idx = path.lastIndexOf('/')
  if (idx <= 0) return ''
  return path.slice(0, idx)
}

function getFileExtension(path: string): string {
  const base = getMentionFileName(path)
  const idx = base.lastIndexOf('.')
  if (idx <= 0) return ''
  return base.slice(idx + 1).toLowerCase()
}

function getMentionBadgeText(path: string): string {
  const ext = getFileExtension(path)
  if (ext === 'ts') return 'TS'
  if (ext === 'tsx') return 'TSX'
  if (ext === 'js') return 'JS'
  if (ext === 'jsx') return 'JSX'
  if (ext === 'json') return '{}'
  return ''
}

function getMentionBadgeClass(path: string): string {
  const ext = getFileExtension(path)
  if (ext.startsWith('ts')) return 'ts'
  if (ext.startsWith('js')) return 'js'
  if (ext === 'json') return 'json'
  return 'default'
}

function isMarkdownFile(path: string): boolean {
  const ext = getFileExtension(path)
  return ext === 'md' || ext === 'mdx'
}

function skillSourceBadge(skill: SkillItem): SkillSourceBadge {
  const path = skill.path.toLowerCase()
  if (path.includes('/plugins/cache/')) {
    return { badge: 'P', badgeLabel: 'Plugin', badgeTone: 'plugin' }
  }
  if (skill.scope === 'repo') {
    return { badge: 'R', badgeLabel: 'Repo', badgeTone: 'repo' }
  }
  if (skill.scope === 'system') {
    return { badge: 'S', badgeLabel: 'System', badgeTone: 'system' }
  }
  return { badge: 'U', badgeLabel: 'User', badgeTone: 'user' }
}

function onSkillDropdownToggle(path: string, checked: boolean): void {
  const promptPath = promptPathFromOptionValue(path)
  if (promptPath) {
    onPromptDropdownToggle(promptPath)
    return
  }

  if (checked) {
    const skill = (props.skills ?? []).find((s) => s.path === path)
    if (skill && !selectedSkills.value.some((s) => s.path === path)) {
      selectedSkills.value = [...selectedSkills.value, skill]
    }
  } else {
    selectedSkills.value = selectedSkills.value.filter((s) => s.path !== path)
  }
}

function onDocumentClick(event: MouseEvent): void {
  const target = event.target as Node | null
  if (!target) return

  const attachRoot = attachMenuRootRef.value
  const attachMenu = attachMenuRef.value
  const clickPath = event.composedPath()
  if (isAttachMenuOpen.value && attachRoot && !clickPath.includes(attachRoot) && (!attachMenu || !clickPath.includes(attachMenu)) && !(target instanceof Element && target.closest('.search-dropdown-menu-wrap, .composer-dropdown-menu-wrap'))) {
    closeAttachMenu()
  }

  const contextRoot = contextUsageRootRef.value
  if (isContextDetailsOpen.value && contextRoot && !contextRoot.contains(target)) {
    isContextDetailsOpen.value = false
  }

  if (isPromptHistorySearchOpen.value && !promptHistorySearchRootRef.value?.contains(target)) {
    closePromptHistorySearch()
  }

  const autocompleteRoot = composerAutocompleteRootRef.value
  const input = inputRef.value
  if (
    isComposerAutocompleteOpen.value
    && target !== input
    && (!autocompleteRoot || !autocompleteRoot.contains(target))
  ) {
    closeComposerAutocomplete()
  }
}

function toggleContextUsageDetails(): void {
  isContextDetailsOpen.value = !isContextDetailsOpen.value
}

function closeContextUsageDetails(): void {
  isContextDetailsOpen.value = false
}

onMounted(() => {
  document.addEventListener('click', onDocumentClick)
  window.addEventListener('drop', onWindowDragCleanup)
  window.addEventListener('dragend', onWindowDragCleanup)
  window.addEventListener('blur', onWindowDragCleanup)
  void reloadPrompts()
  queueComposerOverflowMeasurement()
})

defineExpose<ThreadComposerExposed>({
  hydrateDraft,
  appendTextToDraft,
  hasUnsavedDraft: () => hasUnsavedDraft.value,
})

onBeforeUnmount(() => {
  attachmentSessionToken += 1
  draftGeneration.value += 1
  removeAttachMenuLayout()
  resetAttachFileSearch()
  document.removeEventListener('click', onDocumentClick)
  window.removeEventListener('drop', onWindowDragCleanup)
  window.removeEventListener('dragend', onWindowDragCleanup)
  window.removeEventListener('blur', onWindowDragCleanup)
  window.removeEventListener('pointerup', onDictationPressEnd)
  window.removeEventListener('pointercancel', onDictationPressEnd)
  window.removeEventListener('blur', onDictationPressEnd)
  if (fileMentionDebounceTimer) {
    clearTimeout(fileMentionDebounceTimer)
  }
})

watch(
  () => props.activeThreadId,
  (nextThreadId) => {
    cancelDictation()
    closeAttachMenu()
    if (lastActiveThreadId) {
      persistDraftForThread(lastActiveThreadId, getCurrentDraftPayload())
    }
    clearDraftState()
    const restored = loadPersistedDraftForThread(nextThreadId)
    if (restored) {
      replaceDraftState(restored)
      onInputChange()
    }
    lastActiveThreadId = nextThreadId.trim()
  },
  { immediate: true },
)

watch([draft, selectedImages, fileAttachments, selectedSkills, selectedMentions], () => {
  if (!lastActiveThreadId) return
  persistDraftForThread(lastActiveThreadId, getCurrentDraftPayload())
}, { deep: true })

watch(draft, () => {
  queueComposerOverflowMeasurement()
})

watch(attachFileSearchQuery, queueAttachFileSearch)
watch(promptHistoryQuery, () => { promptHistoryHighlightedIndex.value = 0 })

watch(
  () => props.cwd,
  () => {
    if (isFileMentionOpen.value) {
      void queueFileMentionSearch()
    }
    if (isAttachFileSearchOpen.value) closeAttachMenu()
  },
)

watch(
  inProgressMode,
  (nextMode) => {
    activeInProgressMode.value = nextMode
  },
)

watch(
  () => props.activeThreadId,
  () => {
    isContextDetailsOpen.value = false
  },
)


watch(
  contextUsageView,
  (nextView) => {
    if (!nextView) isContextDetailsOpen.value = false
  },
)

</script>

<style scoped>
@reference "tailwindcss";

.thread-composer {
  @apply w-full max-w-[min(var(--chat-column-max,72rem),100%)] mx-auto;
}

.thread-composer:has(.thread-composer-input-wrap--expanded) {
  @apply fixed inset-x-0 bottom-0 top-0 max-w-none px-3 pb-3 pt-8 sm:px-6 sm:pb-6 sm:pt-10;
  z-index: var(--ui-z-fullscreen);
  background: var(--mac-main);
  height: 100dvh;
}

.thread-composer-shell {
  @apply relative border p-2;
  border-radius: var(--ui-radius-panel);
  border-color: var(--mac-border-strong);
  background: var(--mac-surface);
  box-shadow: 0 18px 48px rgb(30 49 73 / 15%), inset 0 1px 0 var(--mac-highlight);
  -webkit-backdrop-filter: blur(22px) saturate(150%);
  backdrop-filter: blur(22px) saturate(150%);
}

.thread-composer:has(.thread-composer-input-wrap--expanded) .thread-composer-shell {
  @apply mx-auto flex h-full w-full max-w-[min(var(--chat-column-max,72rem),100%)] flex-col overflow-hidden shadow-2xl;
}

.thread-composer-shell--drag-active {
  @apply border-zinc-900 shadow-md;
}

.thread-composer-shell--no-top-radius {
  @apply rounded-t-none border-t-0;
}

.thread-composer-attachments {
  @apply mb-2 flex flex-wrap gap-2;
}

.thread-composer:has(.thread-composer-input-wrap--expanded) .thread-composer-attachments {
  @apply max-h-28 shrink-0 overflow-y-auto pt-1;
}

.thread-composer-attachment {
  @apply inline-flex items-center gap-1;
}

.thread-composer-attachment-preview {
  @apply block h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-zinc-200 bg-zinc-50 p-0 cursor-zoom-in;
}

.thread-composer-attachment-image {
  @apply h-full w-full object-cover;
}

.thread-composer-attachment-remove {
  @apply inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border-0 bg-black/70 text-base leading-none text-white;
}

.thread-composer-image-modal-backdrop {
  @apply fixed inset-0 flex items-center justify-center bg-black/40 p-6;
  z-index: var(--ui-z-preview);
  cursor: zoom-out;
}

.thread-composer-image-modal-content {
  @apply relative z-10 max-w-[min(92vw,1100px)] max-h-[92vh];
  cursor: default;
}

.thread-composer-image-modal-close {
  @apply absolute right-2 top-2 z-10 flex h-11 w-11 items-center justify-center rounded-full border border-slate-300 bg-white/90 text-slate-900;
}

.thread-composer-image-modal-close-icon {
  @apply h-5 w-5;
}

.thread-composer-image-modal-image {
  @apply block max-h-[90vh] max-w-full rounded-2xl bg-white shadow-2xl;
}

.thread-composer-file-chips {
  @apply mb-2 flex flex-wrap gap-1.5;
}

.thread-composer-folder-chips {
  @apply mb-2 flex flex-wrap gap-1.5;
}

.thread-composer-folder-chip {
  @apply inline-flex items-center gap-1 rounded-md border border-amber-200 bg-amber-50 px-2 py-0.5 text-xs text-amber-800;
}

.thread-composer-folder-chip-icon {
  @apply h-3.5 w-3.5 text-amber-600 shrink-0;
}

.thread-composer-folder-chip-name {
  @apply truncate max-w-40 font-medium;
}

.thread-composer-folder-chip-meta {
  @apply text-amber-700/90;
}

.thread-composer-folder-chip-remove {
  @apply ml-0.5 inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border-0 bg-transparent text-amber-600 transition hover:bg-amber-200 hover:text-amber-800 text-xs leading-none p-0;
}

.thread-composer-file-chip {
  @apply inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-zinc-50 px-2 py-0.5 text-xs text-zinc-700;
}

.thread-composer-file-chip-icon {
  @apply h-3.5 w-3.5 text-zinc-400 shrink-0;
}

.thread-composer-file-chip-name {
  @apply truncate max-w-40 font-mono;
}

.thread-composer-file-chip-remove {
  @apply ml-0.5 inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border-0 bg-transparent text-zinc-400 transition hover:bg-zinc-200 hover:text-zinc-700 text-xs leading-none p-0;
}

.thread-composer-chat-chips {
  @apply mb-2 flex flex-wrap gap-1.5;
}

.thread-composer-chat-chip {
  @apply inline-flex max-w-full items-center gap-1 rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-xs text-sky-700;
}

.thread-composer-chat-chip-icon {
  @apply h-3.5 w-3.5 shrink-0;
}

.thread-composer-chat-chip-name {
  @apply min-w-0 max-w-48 truncate;
}

.thread-composer-chat-chip-remove {
  @apply ml-0.5 border-0 bg-transparent p-0 text-sm leading-none text-sky-500 hover:text-sky-800;
}

.thread-composer-skill-chips {
  @apply mb-2 flex flex-wrap gap-1.5;
}

.thread-composer-skill-chip {
  @apply inline-flex items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs text-emerald-700;
}

.thread-composer-skill-chip-name {
  @apply min-w-0 max-w-[12rem] truncate border-0 bg-transparent p-0 text-left font-medium text-inherit underline-offset-2 transition hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-emerald-500;
}

.thread-composer-skill-chip-remove {
  @apply ml-0.5 inline-flex h-3.5 w-3.5 items-center justify-center rounded-full border-0 bg-transparent text-emerald-500 transition hover:bg-emerald-200 hover:text-emerald-700 text-xs leading-none p-0;
}

.thread-composer-rate-limit {
  @apply mb-1.5 px-1 text-[11px] leading-5 text-zinc-500;
}

.thread-composer-rate-limit-row {
  @apply flex min-w-0 items-center gap-x-1.5 gap-y-1;
}

.thread-composer-rate-limit-value {
  @apply min-w-0 flex-1 truncate;
}

.thread-composer-input-wrap {
  @apply relative;
}

.thread-composer-input-wrap--expanded {
  @apply min-h-0 flex-1;
}

.thread-composer-input-wrap--drag-active {
  @apply rounded-xl bg-zinc-50;
}

.thread-composer-drop-overlay {
  @apply pointer-events-none absolute inset-0 z-30 flex items-center justify-center rounded-xl border border-dashed border-zinc-900 bg-white/90;
}

.thread-composer-drop-overlay-copy {
  @apply rounded-full bg-zinc-900 px-3 py-1 text-xs font-medium text-white shadow-sm;
}

.thread-composer-file-mentions {
  @apply absolute left-0 right-0 bottom-[calc(100%+8px)] max-h-52 overflow-y-auto border p-1;
  z-index: var(--ui-z-popover);
  border-radius: var(--ui-radius-card);
  border-color: var(--mac-border-strong);
  background: var(--mac-solid);
  box-shadow: var(--mac-shadow-menu);
}

.thread-composer-autocomplete {
  @apply absolute left-0 right-0 bottom-[calc(100%+8px)] overflow-hidden border;
  z-index: var(--ui-z-popover);
  border-radius: var(--ui-radius-card);
  border-color: var(--mac-border-strong);
  background: var(--mac-solid);
  box-shadow: var(--mac-shadow-menu);
}

.thread-composer-autocomplete-list {
  @apply max-h-72 overflow-y-auto p-1;
}

.thread-composer-autocomplete-row {
  @apply flex min-h-9 w-full min-w-0 items-baseline gap-3 rounded-lg border-0 bg-transparent px-2.5 py-1.5 text-left text-xs text-zinc-700 transition-colors hover:bg-zinc-100;
}

.thread-composer-autocomplete-row.is-active {
  @apply bg-zinc-100;
}

.thread-composer-autocomplete-lead {
  @apply flex min-w-0 basis-[42%] items-baseline gap-2;
}

.thread-composer-autocomplete-name {
  @apply min-w-0 truncate font-medium text-sky-700;
}

.thread-composer-autocomplete-type {
  @apply shrink-0 text-[10px] text-zinc-500;
}

.thread-composer-autocomplete-description {
  @apply min-w-0 flex-1 truncate text-zinc-500;
}

.thread-composer-autocomplete-empty {
  @apply px-3 py-3 text-center text-xs text-zinc-500;
}

.thread-composer-autocomplete-footer {
  @apply border-t border-zinc-100 px-3 py-2 text-[11px] text-zinc-400;
}

.thread-composer-prompt-history {
  @apply absolute left-0 right-0 bottom-[calc(100%+8px)] overflow-hidden border p-1;
  z-index: var(--ui-z-popover);
  border-radius: var(--ui-radius-card);
  border-color: var(--mac-border-strong);
  background: var(--mac-solid);
  box-shadow: var(--mac-shadow-menu);
}

.thread-composer-prompt-history-input {
  @apply w-full rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm text-zinc-900 outline-none placeholder:text-zinc-500 focus:border-sky-500;
}

.thread-composer-prompt-history-list {
  @apply mt-1 max-h-64 overflow-y-auto;
}

.thread-composer-prompt-history-row {
  @apply block w-full truncate rounded-lg border-0 bg-transparent px-3 py-2 text-left text-sm text-zinc-800 hover:bg-zinc-100;
}

.thread-composer-prompt-history-row.is-active {
  @apply bg-zinc-100;
}

.thread-composer-prompt-history-empty {
  @apply px-3 py-3 text-sm text-zinc-500;
}

.thread-composer-file-mention-row {
  @apply flex min-h-9 w-full items-center gap-2 rounded-lg border-0 bg-transparent px-2 py-1.5 text-left text-xs text-zinc-700 transition-colors hover:bg-zinc-100;
}

.thread-composer-file-mention-row.is-active {
  @apply bg-zinc-100;
}

.thread-composer-file-mention-icon-badge {
  @apply inline-flex h-5 min-w-5 items-center justify-center rounded px-1 text-[9px] font-semibold leading-none;
}

.thread-composer-file-mention-icon-badge.is-ts {
  @apply bg-zinc-700 text-white;
}

.thread-composer-file-mention-icon-badge.is-js {
  @apply bg-zinc-600 text-white;
}

.thread-composer-file-mention-icon-badge.is-json {
  @apply bg-zinc-600 text-white;
}

.thread-composer-file-mention-icon-markdown {
  @apply inline-flex h-5 min-w-5 items-center justify-center text-sm leading-none text-zinc-700;
}

.thread-composer-file-mention-icon-file {
  @apply h-4 w-4 text-zinc-600;
}

.thread-composer-file-mention-text {
  @apply min-w-0 flex items-baseline gap-2;
}

.thread-composer-file-mention-name {
  @apply truncate text-zinc-900;
}

.thread-composer-file-mention-dir {
  @apply truncate text-zinc-400;
}

.thread-composer-file-mention-empty {
  @apply px-2 py-1.5 text-xs text-zinc-500;
}

.thread-composer-input {
  @apply w-full min-w-0 min-h-11 max-h-40 rounded-xl border-0 bg-transparent px-1 py-2 pr-10 text-sm text-zinc-900 outline-none transition resize-none overflow-y-auto;
}

.thread-composer-input-wrap--expanded .thread-composer-input {
  @apply h-full max-h-none pr-12 pt-3 text-base leading-6;
}

.thread-composer-input:focus {
  @apply ring-0;
}

.thread-composer-input:disabled {
  @apply bg-zinc-100 text-zinc-500 cursor-not-allowed;
}

.thread-composer-expand {
  @apply absolute right-0.5 top-0.5 inline-flex h-8 w-8 items-center justify-center rounded-full border-0 bg-zinc-100 text-zinc-500 shadow-sm transition-colors hover:bg-zinc-200 hover:text-zinc-900 disabled:cursor-not-allowed disabled:text-zinc-400;
}

.thread-composer-expand-icon {
  @apply h-[18px] w-[18px];
}

.thread-composer-controls {
  @apply relative mt-1.5 flex min-w-0 items-center gap-1.5 overflow-visible pb-px;
}

.thread-composer-controls--recording {
  @apply gap-1.5;
}

.thread-composer-leading-controls {
  @apply flex min-w-0 items-center gap-1.5;
}

.thread-composer-attach {
  @apply relative shrink-0;
}

.thread-composer-attach-trigger {
  @apply inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border-0 bg-transparent pb-px text-xl leading-tight text-zinc-700 transition-colors hover:bg-zinc-100 hover:text-zinc-900 disabled:cursor-not-allowed disabled:text-zinc-400;
}

.thread-composer-attach-menu {
  @apply absolute bottom-11 left-0 w-72 max-w-[calc(100vw-1rem)] border p-1;
  z-index: var(--ui-z-popover);
  border-radius: var(--ui-radius-card);
  border-color: var(--mac-border-strong);
  background: var(--mac-solid);
  box-shadow: var(--mac-shadow-menu);
  -webkit-backdrop-filter: blur(var(--ui-blur-float)) saturate(145%);
  backdrop-filter: blur(var(--ui-blur-float)) saturate(145%);
}

.thread-composer-attach-menu.is-file-search {
  width: 44rem;
}

@media (max-width: 900px) {
  .thread-composer-attach-menu.is-file-search {
    width: 20rem;
  }
}

.thread-composer-attach-search-header {
  @apply flex items-center gap-1 rounded-lg border border-zinc-200 bg-zinc-50 px-1;
}

.thread-composer-attach-search-back {
  @apply flex h-8 w-8 shrink-0 items-center justify-center rounded-md border-0 bg-transparent text-xl text-zinc-600 hover:bg-zinc-200;
}

.thread-composer-attach-search-input {
  @apply min-w-0 flex-1 border-0 bg-transparent py-2 pr-2 text-sm text-zinc-900 outline-none placeholder:text-zinc-500;
}

.thread-composer-attach-search-results {
  @apply mt-1 max-h-52 overflow-y-auto;
}

.thread-composer-attach-search-result {
  @apply flex w-full items-center gap-2 rounded-lg border-0 bg-transparent px-2 py-1.5 text-left text-sm text-zinc-800 hover:bg-zinc-100;
}

.thread-composer-attach-search-result.is-active {
  @apply bg-zinc-100;
}

.thread-composer-attach-search-result-icon {
  @apply h-4 w-4 shrink-0 text-zinc-500;
}

.thread-composer-attach-search-chat-icon {
  @apply h-4 w-4 shrink-0 text-sky-600;
}

.thread-composer-attach-search-result-text {
  @apply flex min-w-0 flex-1 items-baseline gap-2;
}

.thread-composer-attach-search-result-name {
  @apply max-w-1/2 shrink-0 truncate;
}

.thread-composer-attach-search-result-dir {
  @apply min-w-0 flex-1 truncate text-xs text-zinc-500;
}

.thread-composer-attach-search-status {
  @apply px-2 py-2 text-xs text-zinc-500;
}

.thread-composer-attach-item {
  @apply block w-full rounded-lg border-0 bg-transparent px-3 py-2 text-left text-sm text-zinc-800 transition hover:bg-zinc-100 disabled:cursor-not-allowed disabled:text-zinc-400;
}

.thread-composer-attach-separator {
  @apply my-1 h-px bg-zinc-100;
}

.thread-composer-attach-mode {
  @apply px-3 py-2 flex items-center justify-between gap-2;
}

.thread-composer-attach-mode-label {
  @apply text-sm text-zinc-800;
}

.thread-composer-attach-mode-buttons {
  @apply inline-flex items-center rounded-full border border-zinc-200 bg-white p-0.5;
}

.thread-composer-attach-mode-button {
  @apply rounded-full border-0 bg-transparent px-2 py-1 text-xs text-zinc-600 transition hover:text-zinc-800 disabled:cursor-not-allowed disabled:text-zinc-400;
}

.thread-composer-attach-mode-button.is-active {
  @apply bg-zinc-900 text-white hover:text-white;
}

.thread-composer-attach-setting {
  @apply flex w-full items-center justify-between gap-3 rounded-lg border-0 bg-transparent px-3 py-2 text-left transition hover:bg-zinc-100 disabled:cursor-not-allowed disabled:text-zinc-400;
}

.thread-composer-attach-setting-copy {
  @apply min-w-0 flex flex-col;
}

.thread-composer-attach-setting-label {
  @apply text-sm text-zinc-800;
}

.thread-composer-attach-setting-description {
  @apply mt-0.5 text-xs text-zinc-500;
}

.thread-composer-attach-switch {
  @apply relative h-5 w-9 shrink-0 rounded-full bg-zinc-300 transition-colors;
}

.thread-composer-attach-switch::after {
  content: '';
  @apply absolute left-0.5 top-0.5 h-4 w-4 rounded-full bg-white transition-transform shadow-sm;
}

.thread-composer-attach-switch.is-on {
  @apply bg-emerald-600;
}

.thread-composer-attach-switch.is-on::after {
  transform: translateX(16px);
}

.thread-composer-attach-switch.is-busy {
  @apply opacity-70;
}

.thread-composer-attach-switch.is-disabled {
  @apply opacity-50;
}

.thread-composer-control {
  @apply shrink-1 min-w-0;
}

.thread-composer-permission-control {
  @apply max-w-[4.75rem] shrink sm:max-w-28;
}

.thread-composer-permission-control :deep(.composer-dropdown-menu) {
  @apply min-w-[9rem];
}

.thread-composer-skill-control {
  @apply max-w-12 shrink sm:max-w-24;
}

.thread-composer-model-reasoning-control {
  @apply ml-auto w-[6.5rem] shrink-0 sm:w-[clamp(7.5rem,18vw,10rem)];
}

.thread-composer-plan-mode-indicator {
  @apply inline-flex h-8 shrink-0 items-center gap-1 rounded-full border border-sky-200 bg-sky-50 px-2 text-xs font-semibold text-sky-800 transition hover:border-sky-300 hover:bg-sky-100;
}

.thread-composer-plan-mode-indicator-dot {
  @apply h-1.5 w-1.5 rounded-full bg-sky-500;
}

.thread-composer-clarify-first-indicator {
  @apply border-amber-200 bg-amber-50 text-amber-800 hover:border-amber-300 hover:bg-amber-100;
}

.thread-composer-clarify-first-indicator .thread-composer-plan-mode-indicator-dot {
  @apply bg-amber-500;
}

.thread-composer-control :deep(.composer-dropdown-value) {
  @apply truncate;
}

.thread-composer-mobile-settings-trigger {
  @apply hidden;
}

.thread-composer-mobile-settings-backdrop {
  @apply fixed inset-0 hidden items-end p-2;
  z-index: var(--ui-z-modal);
  background: var(--mac-overlay);
}

.thread-composer-mobile-settings-sheet {
  @apply w-full max-h-[calc(100dvh-1rem)] overflow-y-auto border px-3 pt-2;
  border-radius: var(--ui-radius-sheet);
  border-color: var(--mac-border-strong);
  background: var(--mac-solid);
  color: var(--mac-text);
  box-shadow: var(--mac-shadow-menu);
  -webkit-backdrop-filter: blur(var(--ui-blur-float)) saturate(150%);
  backdrop-filter: blur(var(--ui-blur-float)) saturate(150%);
  padding-bottom: calc(1rem + env(safe-area-inset-bottom));
}

.thread-composer-mobile-settings-grabber {
  @apply mx-auto h-1 w-10 rounded-full bg-zinc-300;
}

.thread-composer-mobile-settings-header {
  @apply sticky top-0 z-10 mt-2 flex min-w-0 items-center justify-between gap-2 py-1;
  background: linear-gradient(to bottom, var(--mac-solid) 78%, transparent);
}

.thread-composer-mobile-settings-heading {
  @apply min-w-0 flex-1;
}

.thread-composer-mobile-settings-eyebrow {
  @apply m-0 text-xs font-medium uppercase tracking-[0.08em] text-zinc-500;
}

.thread-composer-mobile-settings-title {
  @apply mt-0.5 truncate text-lg font-semibold text-zinc-900;
  letter-spacing: -0.018em;
}

.thread-composer-mobile-settings-back,
.thread-composer-mobile-settings-close {
  @apply inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full border text-zinc-600 transition-colors;
  border-color: var(--mac-border);
  background: var(--mac-hover);
}

.thread-composer-mobile-settings-back-icon,
.thread-composer-mobile-settings-close-icon {
  @apply h-5 w-5;
}

.thread-composer-mobile-settings-list,
.thread-composer-mobile-settings-options {
  @apply mt-3 overflow-hidden border;
  border-radius: var(--ui-radius-card);
  border-color: var(--mac-border);
  background: color-mix(in srgb, var(--mac-surface-strong) 92%, transparent);
}

.thread-composer-mobile-settings-row,
.thread-composer-mobile-settings-option {
  @apply flex min-h-14 w-full items-center justify-between gap-3 border-0 bg-transparent px-3 py-2.5 text-left text-sm transition-colors;
  color: var(--mac-text);
}

.thread-composer-mobile-settings-row + .thread-composer-mobile-settings-row,
.thread-composer-mobile-settings-option + .thread-composer-mobile-settings-option {
  border-top: 1px solid var(--mac-border);
}

.thread-composer-mobile-settings-row-copy {
  @apply flex min-w-0 flex-1 flex-col gap-0.5;
}

.thread-composer-mobile-settings-row-label {
  @apply font-semibold;
}

.thread-composer-mobile-settings-row-value {
  @apply truncate text-xs;
  color: var(--mac-muted);
}

.thread-composer-mobile-settings-row-chevron {
  @apply h-5 w-5 shrink-0;
  color: var(--mac-faint);
}

.thread-composer-mobile-settings-option.is-selected {
  background: var(--mac-accent-soft);
  color: var(--mac-accent);
  font-weight: 600;
}

.thread-composer-mobile-settings-check {
  @apply inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-sm;
  color: var(--mac-accent);
}

.mobile-settings-enter-active {
  transition: opacity 180ms var(--ui-ease-out);
}

.mobile-settings-leave-active {
  transition: opacity 140ms var(--ui-ease-out);
}

.mobile-settings-enter-active .thread-composer-mobile-settings-sheet {
  transition: transform 240ms var(--ui-ease-drawer);
}

.mobile-settings-leave-active .thread-composer-mobile-settings-sheet {
  transition: transform 170ms var(--ui-ease-out);
}

.mobile-settings-enter-from,
.mobile-settings-leave-to {
  opacity: 0;
}

.mobile-settings-enter-from .thread-composer-mobile-settings-sheet,
.mobile-settings-leave-to .thread-composer-mobile-settings-sheet {
  transform: translateY(100%);
}


.thread-composer-actions {
  @apply flex shrink-0 items-center gap-1.5;
}

.thread-composer-actions--recording {
  @apply ml-0 flex-1;
}

.thread-composer-context {
  --context-usage-accent: rgb(34 197 94);
  @apply relative inline-flex shrink-0 items-center;
}

.thread-composer-context.is-warning {
  --context-usage-accent: rgb(245 158 11);
}

.thread-composer-context.is-danger {
  --context-usage-accent: rgb(239 68 68);
}

.thread-composer-context-button {
  background: conic-gradient(
    var(--context-usage-accent) var(--context-usage-used-percent, 0%),
    rgb(228 228 231) 0
  );
  @apply relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-0 p-0 text-[10px] font-semibold leading-none text-zinc-900 shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-900 focus-visible:ring-offset-2;
  transition: scale var(--ui-duration-fast) var(--ui-ease-out);
}

.thread-composer-context-button::before {
  content: '';
  @apply absolute inset-[3px] rounded-full bg-white;
}

.thread-composer-context-button-label {
  @apply relative z-10 tabular-nums;
}

.thread-composer-context-popover {
  @apply pointer-events-none invisible absolute bottom-[calc(100%+0.75rem)] right-[-0.375rem] w-56 max-w-[calc(100vw-2rem)] translate-y-1 rounded-xl border border-zinc-200 bg-white p-3 text-left text-xs text-zinc-700 opacity-0 shadow-xl;
  z-index: var(--ui-z-popover);
  transition: opacity 140ms var(--ui-ease-out), transform 140ms var(--ui-ease-out), visibility 140ms step-end;
}

.thread-composer-context-popover.is-detail {
  @apply w-72;
}

.thread-composer-context-popover::after {
  content: '';
  @apply absolute -bottom-1.5 right-5 h-3 w-3 rotate-45 border-b border-r border-zinc-200 bg-white;
}

.thread-composer-context.is-open .thread-composer-context-popover {
  @apply pointer-events-auto visible translate-y-0 opacity-100;
  transition: opacity 140ms var(--ui-ease-out), transform 140ms var(--ui-ease-out), visibility 0ms step-start;
}

@media (hover: hover) and (pointer: fine) {
  .thread-composer-context:hover .thread-composer-context-button {
    scale: 1.04;
  }

  .thread-composer-context:hover .thread-composer-context-popover {
    @apply pointer-events-auto visible translate-y-0 opacity-100;
    transition: opacity 140ms var(--ui-ease-out), transform 140ms var(--ui-ease-out), visibility 0ms step-start;
  }
}

.thread-composer-context-popover-title {
  @apply text-sm font-semibold text-zinc-950;
}

.thread-composer-context-popover-summary {
  @apply mt-1 font-medium tabular-nums;
  color: var(--context-usage-accent);
}

.thread-composer-context-popover-hint {
  @apply mt-2 text-[11px] text-zinc-500;
}

.thread-composer-context-popover-list {
  @apply mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5;
}

.thread-composer-context-popover-list dt {
  @apply whitespace-nowrap text-zinc-500;
}

.thread-composer-context-popover-list dd {
  @apply m-0 min-w-0 text-right font-medium text-zinc-800 tabular-nums;
}

.thread-composer-mic {
  @apply inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-0 bg-zinc-100 text-zinc-600 transition hover:bg-zinc-200 hover:text-zinc-900 disabled:cursor-not-allowed disabled:text-zinc-400;
  touch-action: none;
}

.thread-composer-mic--active {
  @apply bg-red-100 text-red-600 hover:bg-red-200 hover:text-red-700;
}

.thread-composer-mic-icon {
  @apply h-5 w-5;
}

.thread-composer-dictation-waveform-wrap {
  @apply min-w-0 flex-1;
}

.thread-composer-dictation-waveform {
  @apply block h-9 w-full text-zinc-500;
}

.thread-composer-dictation-timer {
  @apply shrink-0 text-sm text-zinc-500 tabular-nums;
}

.thread-composer-upload-feedback {
  display: grid;
  gap: 2px;
  color: var(--mac-text);
  font-size: 13px;
  overflow-wrap: anywhere;
}

.thread-composer-dictation-error {
  @apply mb-2 px-1 text-xs text-amber-700;
}

.thread-composer-submit {
  @apply inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-0 bg-zinc-900 text-white transition hover:bg-black disabled:cursor-not-allowed disabled:bg-zinc-200 disabled:text-zinc-500;
}

.thread-composer-submit--queue {
  @apply bg-amber-600 hover:bg-amber-700;
}

.thread-composer-submit-icon {
  @apply h-5 w-5;
}

.thread-composer-stop {
  @apply inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full border-0 bg-zinc-900 text-white transition hover:bg-black disabled:cursor-not-allowed disabled:bg-zinc-200 disabled:text-zinc-500;
}

.thread-composer-stop-icon {
  @apply h-5 w-5;
}

.thread-composer-stop-spinner {
  @apply h-5 w-5 rounded-full border-2 border-current border-t-transparent animate-spin;
}

.thread-composer-hidden-input {
  @apply hidden;
}

@media (max-width: 767px) {
  .thread-composer-shell {
    @apply p-2;
    border-radius: 18px;
  }

  .thread-composer-input {
    @apply min-h-11 py-2;
  }

  .thread-composer-controls {
    @apply mt-1 gap-1;
  }

  .thread-composer-leading-controls {
    @apply shrink-0 gap-1;
  }

  .thread-composer-attach-trigger {
    @apply h-11 w-11 rounded-xl border border-zinc-200 bg-zinc-50 text-2xl shadow-sm hover:bg-zinc-100;
  }

  .thread-composer-skill-control {
    @apply w-14 max-w-none shrink-0;
  }

  .thread-composer-skill-control :deep(.search-dropdown),
  .thread-composer-skill-control :deep(.search-dropdown-trigger) {
    @apply w-full;
  }

  .thread-composer-skill-control :deep(.search-dropdown-trigger) {
    @apply min-h-11 justify-center gap-0.5 rounded-xl border border-zinc-200 bg-zinc-50 px-1.5 text-xs font-medium text-zinc-700 shadow-sm hover:bg-zinc-100;
  }

  .thread-composer-skill-control :deep(.search-dropdown-value) {
    @apply max-w-8 truncate;
  }

  .thread-composer-mobile-settings-trigger {
    @apply inline-flex h-11 min-w-0 flex-1 items-center gap-1 rounded-xl border border-zinc-200 bg-zinc-50 px-1.5 text-left text-xs font-medium text-zinc-800 shadow-sm transition hover:border-zinc-300 hover:bg-white disabled:cursor-not-allowed disabled:text-zinc-400;
  }

  .thread-composer-mobile-settings-icon {
    @apply h-4 w-4 shrink-0 text-zinc-500;
  }

  .thread-composer-mobile-settings-summary {
    @apply min-w-0 flex-1 truncate whitespace-nowrap;
  }

  .thread-composer-mobile-settings-chevron {
    @apply h-4 w-4 shrink-0 text-zinc-500;
  }

  .thread-composer-model-reasoning-control {
    display: inline-flex;
  }

  .thread-composer-plan-mode-indicator {
    @apply h-9 px-2;
  }

  .thread-composer-actions {
    @apply gap-1;
  }

  .thread-composer-mic,
  .thread-composer-submit,
  .thread-composer-stop {
    @apply h-11 w-11;
  }

  .thread-composer-context-button {
    @apply h-11 w-11;
  }

  .thread-composer-mobile-settings-backdrop {
    @apply flex;
  }

  .thread-composer-expand,
  .thread-composer-attachment-remove,
  .thread-composer-folder-chip-remove,
  .thread-composer-file-chip-remove,
  .thread-composer-skill-chip-remove {
    min-width: 2.75rem;
    min-height: 2.75rem;
  }

  .thread-composer-autocomplete-row,
  .thread-composer-file-mention-row,
  .thread-composer-attach-item,
  .thread-composer-attach-setting {
    min-height: 2.75rem;
  }
}

@media (max-width: 359px) {
  .thread-composer-skill-control {
    @apply w-12;
  }

  .thread-composer-skill-control :deep(.search-dropdown-trigger) {
    @apply px-1 text-[11px];
  }

  .thread-composer-mobile-settings-trigger {
    @apply w-11 flex-none justify-center px-0;
  }

  .thread-composer-mobile-settings-summary,
  .thread-composer-mobile-settings-chevron {
    @apply hidden;
  }

}

@media (prefers-reduced-motion: reduce) {
  .mobile-settings-enter-active,
  .mobile-settings-leave-active {
    transition: opacity 100ms linear;
  }

  .mobile-settings-enter-active .thread-composer-mobile-settings-sheet,
  .mobile-settings-leave-active .thread-composer-mobile-settings-sheet,
  .mobile-settings-enter-from .thread-composer-mobile-settings-sheet,
  .mobile-settings-leave-to .thread-composer-mobile-settings-sheet {
    transform: none;
    transition: none;
  }
}
</style>
