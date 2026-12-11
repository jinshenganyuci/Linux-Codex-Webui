<template>
  <section class="conversation-root" @contextmenu.capture="onConversationContextMenu">
    <p v-if="planPersistenceWarning" class="plan-persistence-warning" role="status">
      {{ t('Plan progress could not be saved. Keep this page open until saving recovers.') }}
    </p>
    <p v-if="isLoading" class="conversation-loading">{{ t('Loading messages...') }}</p>

    <p
      v-else-if="messages.length === 0 && pendingRequests.length === 0 && !liveOverlay"
      class="conversation-empty"
    >
      {{ t('No messages in this thread yet.') }}
    </p>

    <ul
      v-else
      ref="conversationListRef"
      class="conversation-list"
      @click="onConversationClick"
      @pointerdown.passive="onConversationUserScrollIntent"
      @scroll="onConversationScroll"
      @touchstart.passive="onConversationUserScrollIntent"
      @wheel.passive="onConversationUserScrollIntent"
    >
      <template v-for="message in messages" :key="message.renderKey || messageIdentityKey(message)">
      <li
        v-if="!hiddenGroupedCommandIds.has(messageIdentityKey(message)) && !hiddenFileChangeMessageIds.has(messageIdentityKey(message))"
        class="conversation-item"
        :data-role="message.role"
        :data-message-type="message.messageType || ''"
      >
        <details v-if="message.runtimeItem" class="runtime-item" :data-status="message.runtimeItem.status">
          <summary>{{ t(message.runtimeItem.title) }} <span>{{ t(message.runtimeItem.status === 'inProgress' ? 'Running' : message.runtimeItem.status === 'failed' ? 'Failed' : message.runtimeItem.status === 'interrupted' || message.runtimeItem.status === 'declined' ? 'Interrupted' : 'Completed') }}</span></summary>
          <pre v-if="message.runtimeItem.body">{{ message.runtimeItem.body }}</pre>
          <p v-if="message.runtimeItem.truncated">{{ t('Output preview truncated') }}</p>
          <a v-if="message.runtimeItem.agentThreadId" :href="childHref(message.runtimeItem.agentThreadId)">{{ t('Open subagent conversation') }}</a>
        </details>
        <div v-else-if="isCommandMessage(message)" class="message-row" data-role="system">
          <div class="message-stack" data-role="system">
            <button
              v-if="getGroupedCommandsForLatest(message).length > 0"
              type="button"
              class="cmd-row cmd-row-group cmd-compact"
              :class="[commandStatusClass(message), { 'cmd-expanded': isCommandGroupExpanded(message) }]"
              @click="toggleCommandGroup(message)"
            >
              <span class="cmd-chevron" :class="{ 'cmd-chevron-open': isCommandGroupExpanded(message) }">▶</span>
              <span class="cmd-group-label">{{ commandGroupSummaryLabel(message) }}</span>
              <span class="cmd-status">{{ commandGroupSummaryStatus(message) }}</span>
            </button>
            <div
              v-if="getGroupedCommandsForLatest(message).length > 0"
              class="cmd-group-wrap"
              :class="{ 'cmd-group-visible': isCommandGroupExpanded(message) }"
            >
              <div class="cmd-group-inner">
                <div
                  v-for="cmd in getCommandBlockForLatest(message)"
                  :key="`grouped-cmd-${messageIdentityKey(cmd)}`"
                  class="worked-cmd-item"
                >
                  <CommandExecutionBlock
                    :instance-id="`timeline-group:${messageIdentityKey(message)}:${messageIdentityKey(cmd)}`"
                    :command="cmd.commandExecution?.command || ''"
                    :output="displayCommandOutput(cmd)"
                    :status-label="commandStatusLabel(cmd)"
                    :status-class="commandStatusClass(cmd)"
                    :expanded="isCommandGroupExpanded(message) && isCommandExpanded(cmd)"
                    :compact="true"
                    :condensed="isCommandOutputCondensed(cmd)"
                    :command-fallback="t('(command)')"
                    :empty-output-label="t('(no output)')"
                    @toggle="toggleCommandExpand(cmd)"
                  />
                </div>
              </div>
            </div>
            <template v-else>
              <CommandExecutionBlock
                :instance-id="`timeline:${messageIdentityKey(message)}`"
                :command="message.commandExecution?.command || ''"
                :output="displayCommandOutput(message)"
                :status-label="commandStatusLabel(message)"
                :status-class="commandStatusClass(message)"
                :expanded="isCommandExpanded(message)"
                :compact="isCommandCompact(message)"
                :condensed="isCommandOutputCondensed(message)"
                :command-fallback="t('(command)')"
                :empty-output-label="t('(no output)')"
                @toggle="toggleCommandExpand(message)"
              />
            </template>
          </div>
        </div>

        <div
          v-else-if="isFileChangeMessage(message)"
          class="message-row"
          :data-role="message.role"
          :data-message-type="message.messageType || ''"
        >
          <div class="message-stack" :data-role="message.role">
            <article class="message-body" :data-role="message.role">
              <section v-if="readStandaloneFileChangeSummary(message)" class="file-change-summary-block">
                <button
                  type="button"
                  class="cmd-row cmd-row-group cmd-compact file-change-summary-row"
                  :class="{ 'cmd-expanded': isFileChangeSummaryExpanded(message) }"
                  @click="toggleFileChangeSummary(message)"
                >
                  <span class="cmd-chevron" :class="{ 'cmd-chevron-open': isFileChangeSummaryExpanded(message) }">▶</span>
                  <span class="file-change-summary-label">
                    {{ fileChangeSummaryLabel(readStandaloneFileChangeSummary(message)) }}
                  </span>
                  <span class="file-change-summary-status">
                    <span
                      v-for="part in fileChangeSummaryStatusParts(readStandaloneFileChangeSummary(message))"
                      :key="`summary-status:${messageIdentityKey(message)}:${part.tone}:${part.label}`"
                      class="file-change-signed-count"
                      :data-tone="part.tone"
                    >
                      {{ part.label }}
                    </span>
                  </span>
                </button>
                <div class="cmd-group-wrap" :class="{ 'cmd-group-visible': isFileChangeSummaryExpanded(message) }">
                  <div class="file-change-panel-inner">
                    <ul class="file-change-list">
                      <li
                        v-for="change in readStandaloneFileChangeSummary(message)?.changes ?? []"
                        :key="`file-change:${messageIdentityKey(message)}:${change.path}:${change.movedToPath || ''}`"
                        class="file-change-item"
                      >
                        <span class="file-change-badge" :data-operation="fileChangeOperationTone(change)">
                          {{ fileChangeOperationLabel(change) }}
                        </span>
                        <button
                          type="button"
                          class="file-change-path-button"
                          :title="change.path"
                          @click="openDiffViewer(readStandaloneFileChangeSummary(message), change)"
                        >
                          {{ displayFileChangePath(change.path) }}
                        </button>
                        <span v-if="change.movedToPath" class="file-change-arrow">→</span>
                        <button
                          v-if="change.movedToPath"
                          type="button"
                          class="file-change-path-button"
                          :title="change.movedToPath"
                          @click="openDiffViewer(readStandaloneFileChangeSummary(message), change)"
                        >
                          {{ displayFileChangePath(change.movedToPath) }}
                        </button>
                        <span v-if="change.addedLineCount > 0 || change.removedLineCount > 0" class="file-change-delta">
                          <span
                            v-for="part in fileChangeDeltaParts(change)"
                            :key="`change-delta:${messageIdentityKey(message)}:${change.path}:${part.tone}:${part.label}`"
                            class="file-change-signed-count"
                            :data-tone="part.tone"
                          >
                            {{ part.label }}
                          </span>
                        </span>
                      </li>
                    </ul>
                    <div v-if="isFileChangeActionable(readStandaloneFileChangeSummary(message))" class="file-change-actions">
                      <p v-if="fileChangeActionErrorText(readStandaloneFileChangeSummary(message))" class="file-change-action-error">
                        {{ fileChangeActionErrorText(readStandaloneFileChangeSummary(message)) }}
                      </p>
                      <button
                        type="button"
                        class="file-change-action-button"
                        :disabled="fileChangeActionStatus(readStandaloneFileChangeSummary(message)) === 'undoing' || fileChangeActionStatus(readStandaloneFileChangeSummary(message)) === 'redoing'"
                        :title="fileChangeNextAction(readStandaloneFileChangeSummary(message)) === 'redo' ? t('Redo file changes from this turn') : t('Undo file changes from this turn')"
                        :aria-label="fileChangeNextAction(readStandaloneFileChangeSummary(message)) === 'redo' ? t('Redo file changes from this turn') : t('Undo file changes from this turn')"
                        @click="runFileChangeAction(readStandaloneFileChangeSummary(message), fileChangeNextAction(readStandaloneFileChangeSummary(message)))"
                      >
                        <IconTablerArrowBackUp
                          class="icon-svg file-change-action-icon"
                          :class="{ 'file-change-action-icon-redo': fileChangeNextAction(readStandaloneFileChangeSummary(message)) === 'redo' }"
                        />
                        {{ fileChangeActionLabel(readStandaloneFileChangeSummary(message)) }}
                      </button>
                    </div>
                  </div>
                </div>
              </section>
            </article>
          </div>
        </div>

        <div v-else class="message-row" :data-role="message.role" :data-message-type="message.messageType || ''">
          <div class="message-stack" :data-role="message.role">
            <article class="message-body" :data-role="message.role">
              <ul
                v-if="message.images && message.images.length > 0"
                class="message-image-list"
                :class="{ 'message-generated-image-list': message.messageType === 'imageView' }"
                :data-role="message.role"
              >
                <li v-for="imageUrl in message.images" :key="imageUrl" class="message-image-item">
                  <button
                    class="message-image-button"
                    type="button"
                    :aria-label="t('Open image preview')"
                    @click.stop="openImageModal(imageUrl)"
                  >
                    <img
                      class="message-image-preview"
                      :class="{ 'message-generated-image-preview': message.messageType === 'imageView' }"
                      :src="imageUrl"
                      :alt="message.messageType === 'imageView' ? 'Generated image' : 'Message image preview'"
                      loading="lazy"
                    />
                  </button>
                </li>
              </ul>

              <div v-if="message.fileAttachments && message.fileAttachments.length > 0" class="message-file-attachments">
                <span v-for="att in message.fileAttachments" :key="`${messageIdentityKey(message)}:${att.path}`" class="message-file-chip">
                  <span class="message-file-chip-icon">📄</span>
                  <a
                    class="message-file-link message-file-chip-name"
                    :href="toBrowseUrl(att.path)"
                    target="_blank"
                    rel="noopener noreferrer"
                    :title="att.path"
                  >
                    {{ att.label }}
                  </a>
                </span>
              </div>

              <div v-if="message.skills && message.skills.length > 0" class="message-skill-attachments">
                <a
                  v-for="skill in message.skills"
                  :key="`${messageIdentityKey(message)}:${skill.path}`"
                  class="message-skill-chip"
                  :href="toBrowseUrl(skill.path)"
                  :title="skill.path"
                >
                  <span class="message-skill-chip-prefix">{{ t('Skill') }}</span>
                  <span class="message-skill-chip-name">{{ skill.name }}</span>
                </a>
              </div>

              <div v-if="message.mentions && message.mentions.length > 0" class="message-chat-attachments">
                <a
                  v-for="mention in message.mentions"
                  :key="`${message.id}:${mention.path}`"
                  class="message-chat-chip"
                  :href="toLocalThreadUrl(mention.path) ?? undefined"
                  :title="mention.path"
                >
                  <IconChatBubble class="message-chat-chip-prefix" />
                  <span class="message-chat-chip-name">{{ mention.name }}</span>
                </a>
              </div>

              <article v-if="message.text.length > 0" class="message-card" :data-role="message.role">
                <div v-if="message.isAutomationRun" class="automation-message-label">
                  <span>{{ t('Sent via automation') }}</span>
                  <code v-if="message.automationDisplayName">{{ message.automationDisplayName }}</code>
                </div>
                <div
                  v-if="isRequestUserInputSummaryMessage(message)"
                  class="request-user-input-summary"
                  :data-status="message.requestUserInputSummary?.status"
                >
                  <button
                    type="button"
                    class="request-user-input-summary-header"
                    :aria-expanded="isRequestUserInputSummaryExpanded(message)"
                    @click="toggleRequestUserInputSummary(message)"
                  >
                    <span class="request-user-input-summary-title">{{ t('Planning clarification') }}</span>
                    <span class="request-user-input-summary-count">
                      {{ requestUserInputSummaryCountLabel(message) }}
                    </span>
                    <span
                      class="request-user-input-summary-badge"
                      :data-status="message.requestUserInputSummary?.status"
                    >
                      {{ requestUserInputSummaryStatusLabel(message) }}
                    </span>
                    <span
                      class="request-user-input-summary-chevron"
                      :data-expanded="isRequestUserInputSummaryExpanded(message)"
                      aria-hidden="true"
                    >▶</span>
                  </button>
                  <div
                    v-if="isRequestUserInputSummaryExpanded(message)"
                    class="request-user-input-summary-body"
                  >
                    <div
                      v-for="question in message.requestUserInputSummary?.questions ?? []"
                      :key="`${messageIdentityKey(message)}:${question.id}`"
                      class="request-user-input-summary-question"
                    >
                      <p class="request-user-input-summary-question-title">
                        {{ question.header || question.question }}
                      </p>
                      <p
                        v-if="question.header && question.question && question.header !== question.question"
                        class="request-user-input-summary-question-text"
                      >
                        {{ question.question }}
                      </p>
                      <p class="request-user-input-summary-answer">
                        <span class="request-user-input-summary-answer-label">{{ t('Answer') }}</span>
                        <span>{{ requestUserInputQuestionAnswerLabel(question, message) }}</span>
                      </p>
                    </div>
                  </div>
                </div>
                <div v-else-if="message.messageType === 'worked'" class="worked-separator-wrap" aria-live="polite">
                  <button type="button" class="worked-separator" @click="toggleWorkedExpand(message)">
                    <span class="worked-separator-line" aria-hidden="true" />
                    <span class="worked-chevron" :class="{ 'worked-chevron-open': isWorkedExpanded(message) }">▶</span>
                    <p class="worked-separator-text">{{ message.text }}</p>
                    <span class="worked-separator-line" aria-hidden="true" />
                  </button>
                  <div v-if="isWorkedExpanded(message)" class="worked-details">
                    <div
                      v-for="cmd in getCommandsForWorked(messages, messages.indexOf(message))"
                      :key="`worked-cmd-${messageIdentityKey(cmd)}`"
                      class="worked-cmd-item"
                    >
                      <CommandExecutionBlock
                        :instance-id="`worked:${messageIdentityKey(message)}:${messageIdentityKey(cmd)}`"
                        :command="cmd.commandExecution?.command || ''"
                        :output="displayCommandOutput(cmd)"
                        :status-label="commandStatusLabel(cmd)"
                        :status-class="commandStatusClass(cmd)"
                        :expanded="isCommandExpanded(cmd)"
                        :compact="isCommandCompact(cmd)"
                        :condensed="isCommandOutputCondensed(cmd)"
                        :command-fallback="t('(command)')"
                        :empty-output-label="t('(no output)')"
                        @toggle="toggleCommandExpand(cmd)"
                      />
                    </div>
                  </div>
                </div>
                <div
                  v-else-if="isPlanMessage(message)"
                  class="plan-card"
                  tabindex="-1"
                  :data-plan-identity="planOverrideIdentity(message)"
                  :data-plan-kind="readPlanKind(message)"
                  :data-streaming="message.plan?.lifecycle ? message.plan.lifecycle === 'live' : message.messageType === 'plan.live'"
                  :data-collapsed="!isPlanExpanded(message)"
                  :data-compact-completed="isCompletedPlanCompact(message)"
                  :data-lifecycle="resolvedPlanLifecycle(message)"
                >
                  <button
                    type="button"
                    class="plan-card-header"
                    :aria-expanded="isPlanExpanded(message)"
                    :aria-label="planToggleLabel(message)"
                    @click="togglePlanExpanded(message)"
                  >
                    <span class="plan-card-heading">
                      <span class="plan-card-title">{{ t(readPlanKind(message) === 'proposal' ? 'Proposed plan' : 'Plan') }}</span>
                      <span class="plan-card-summary">{{ isCompletedPlanCompact(message) ? planCompactCountLabel(message) : planSummaryLabel(message) }}</span>
                      <span v-if="readPlanKind(message) === 'checklist' && !isCompletedPlanCompact(message)" class="plan-card-current-step">{{ planCurrentStepLabel(message) }}</span>
                    </span>
                    <span class="plan-card-header-actions">
                      <span v-if="planLifecycleBadge(message)" class="plan-card-badge" :data-lifecycle="resolvedPlanLifecycle(message)">
                        {{ planLifecycleBadge(message) }}
                      </span>
                      <span class="plan-card-chevron" :data-expanded="isPlanExpanded(message)">▶</span>
                    </span>
                  </button>
                  <template v-if="isPlanExpanded(message)">
                    <div
                      v-if="readPlanExplanation(message)"
                      class="plan-card-explanation plan-card-markdown"
                      v-html="renderMarkdownBlocksAsHtml(readPlanExplanation(message))"
                    />
                    <ol v-if="readPlanSteps(message).length > 0" class="plan-step-list">
                      <li
                        v-for="(step, stepIndex) in readPlanSteps(message)"
                        :key="`${messageIdentityKey(message)}:plan-step:${stepIndex}`"
                        class="plan-step-item"
                        :data-status="step.status"
                      >
                        <span class="plan-step-status" :data-status="step.status">{{ planStepStatusIcon(step.status) }}</span>
                        <div class="plan-step-text plan-card-markdown" v-html="renderMarkdownBlocksAsHtml(step.step)" />
                      </li>
                    </ol>
                    <div v-else class="plan-card-markdown" v-html="renderMarkdownBlocksAsHtml(message.text)" />
                    <div v-if="showImplementPlanButton(message)" class="plan-card-actions">
                      <button
                        type="button"
                        class="plan-card-implement-button"
                        @click="implementPlan(message)"
                      >
                        {{ t('Implement plan') }}
                      </button>
                    </div>
                  </template>
                </div>
                <div
                  v-else
                  class="message-text-flow"
                  v-memo="[messageIdentityKey(message), message.text, props.cwd, highlightCacheVersion, markdownImageFailureVersion]"
                >
                  <template v-for="(block, blockIndex) in getMessageBlocks(message)" :key="`block-${blockIndex}`">
                    <p v-if="block.kind === 'paragraph'" class="message-text">
                      <template v-for="(segment, segmentIndex) in getInlineSegments(block.value)" :key="`seg-${blockIndex}-${segmentIndex}`">
                        <span v-if="segment.kind === 'text'">{{ segment.value }}</span>
                        <strong v-else-if="segment.kind === 'bold'" class="message-bold-text">{{ segment.value }}</strong>
                        <em v-else-if="segment.kind === 'italic'" class="message-italic-text">{{ segment.value }}</em>
                        <s v-else-if="segment.kind === 'strikethrough'" class="message-strikethrough-text">{{ segment.value }}</s>
                        <a
                          v-else-if="segment.kind === 'file'"
                          class="message-file-link"
                          :href="toBrowseUrl(segment.path)"
                          target="_blank"
                          rel="noopener noreferrer"
                          :title="segment.path"
                        >
                          {{ segment.displayPath }}
                        </a>
                        <a
                          v-else-if="segment.kind === 'url'"
                          class="message-file-link"
                          :href="segment.href"
                          target="_blank"
                          rel="noopener noreferrer"
                          :title="segment.href"
                        >
                          {{ segment.value }}
                        </a>
                        <code v-else class="message-inline-code">{{ segment.value }}</code>
                      </template>
                    </p>
                    <component
                      :is="headingTag(block.level)"
                      v-else-if="block.kind === 'heading'"
                      class="message-heading"
                      :class="headingClass(block.level)"
                    >
                      <template v-for="(segment, segmentIndex) in getInlineSegments(block.value)" :key="`heading-seg-${blockIndex}-${segmentIndex}`">
                        <span v-if="segment.kind === 'text'">{{ segment.value }}</span>
                        <strong v-else-if="segment.kind === 'bold'" class="message-bold-text">{{ segment.value }}</strong>
                        <em v-else-if="segment.kind === 'italic'" class="message-italic-text">{{ segment.value }}</em>
                        <s v-else-if="segment.kind === 'strikethrough'" class="message-strikethrough-text">{{ segment.value }}</s>
                        <a
                          v-else-if="segment.kind === 'file'"
                          class="message-file-link"
                          :href="toBrowseUrl(segment.path)"
                          target="_blank"
                          rel="noopener noreferrer"
                          :title="segment.path"
                        >
                          {{ segment.displayPath }}
                        </a>
                        <a
                          v-else-if="segment.kind === 'url'"
                          class="message-file-link"
                          :href="segment.href"
                          target="_blank"
                          rel="noopener noreferrer"
                          :title="segment.href"
                        >
                          {{ segment.value }}
                        </a>
                        <code v-else class="message-inline-code">{{ segment.value }}</code>
                      </template>
                    </component>
                    <blockquote v-else-if="block.kind === 'blockquote'" class="message-blockquote">
                      <template v-for="(segment, segmentIndex) in getInlineSegments(block.value)" :key="`quote-seg-${blockIndex}-${segmentIndex}`">
                        <span v-if="segment.kind === 'text'">{{ segment.value }}</span>
                        <strong v-else-if="segment.kind === 'bold'" class="message-bold-text">{{ segment.value }}</strong>
                        <em v-else-if="segment.kind === 'italic'" class="message-italic-text">{{ segment.value }}</em>
                        <s v-else-if="segment.kind === 'strikethrough'" class="message-strikethrough-text">{{ segment.value }}</s>
                        <a
                          v-else-if="segment.kind === 'file'"
                          class="message-file-link"
                          :href="toBrowseUrl(segment.path)"
                          target="_blank"
                          rel="noopener noreferrer"
                          :title="segment.path"
                        >
                          {{ segment.displayPath }}
                        </a>
                        <a
                          v-else-if="segment.kind === 'url'"
                          class="message-file-link"
                          :href="segment.href"
                          target="_blank"
                          rel="noopener noreferrer"
                          :title="segment.href"
                        >
                          {{ segment.value }}
                        </a>
                        <code v-else class="message-inline-code">{{ segment.value }}</code>
                      </template>
                    </blockquote>
                    <ul v-else-if="block.kind === 'unorderedList'" class="message-list message-list-unordered">
                      <li v-for="(item, itemIndex) in block.items" :key="`ul-${blockIndex}-${itemIndex}`" class="message-list-item">
                        <div class="message-list-item-content" v-html="renderListItemContentAsHtml(item)" />
                      </li>
                    </ul>
                    <ul v-else-if="block.kind === 'taskList'" class="message-list message-task-list">
                      <li v-for="(item, itemIndex) in block.items" :key="`task-${blockIndex}-${itemIndex}`" class="message-task-item">
                        <span class="message-task-checkbox" :data-checked="item.checked">{{ item.checked ? '☑' : '☐' }}</span>
                        <div class="message-list-item-text">
                          <template v-for="(segment, segmentIndex) in getInlineSegments(item.text)" :key="`task-seg-${blockIndex}-${itemIndex}-${segmentIndex}`">
                            <span v-if="segment.kind === 'text'">{{ segment.value }}</span>
                            <strong v-else-if="segment.kind === 'bold'" class="message-bold-text">{{ segment.value }}</strong>
                            <em v-else-if="segment.kind === 'italic'" class="message-italic-text">{{ segment.value }}</em>
                            <s v-else-if="segment.kind === 'strikethrough'" class="message-strikethrough-text">{{ segment.value }}</s>
                            <a
                              v-else-if="segment.kind === 'file'"
                              class="message-file-link"
                              :href="toBrowseUrl(segment.path)"
                              target="_blank"
                              rel="noopener noreferrer"
                              :title="segment.path"
                            >
                              {{ segment.displayPath }}
                            </a>
                            <a
                              v-else-if="segment.kind === 'url'"
                              class="message-file-link"
                              :href="segment.href"
                              target="_blank"
                              rel="noopener noreferrer"
                              :title="segment.href"
                            >
                              {{ segment.value }}
                            </a>
                            <code v-else class="message-inline-code">{{ segment.value }}</code>
                          </template>
                        </div>
                      </li>
                    </ul>
                    <ol
                      v-else-if="block.kind === 'orderedList'"
                      class="message-list message-list-ordered"
                      :start="block.start"
                    >
                      <li v-for="(item, itemIndex) in block.items" :key="`ol-${blockIndex}-${itemIndex}`" class="message-list-item">
                        <div class="message-list-item-content" v-html="renderListItemContentAsHtml(item)" />
                      </li>
                    </ol>
                    <div v-else-if="block.kind === 'table'" class="message-table-wrap">
                      <table class="message-table">
                        <thead>
                          <tr>
                            <th
                              v-for="(cell, cellIndex) in block.headers"
                              :key="`th-${blockIndex}-${cellIndex}`"
                              class="message-table-head-cell"
                              :style="{ textAlign: block.alignments[cellIndex] ?? 'left' }"
                            >
                              <template v-for="(segment, segmentIndex) in getInlineSegments(cell)" :key="`th-seg-${blockIndex}-${cellIndex}-${segmentIndex}`">
                                <span v-if="segment.kind === 'text'">{{ segment.value }}</span>
                                <strong v-else-if="segment.kind === 'bold'" class="message-bold-text">{{ segment.value }}</strong>
                                <em v-else-if="segment.kind === 'italic'" class="message-italic-text">{{ segment.value }}</em>
                                <s v-else-if="segment.kind === 'strikethrough'" class="message-strikethrough-text">{{ segment.value }}</s>
                                <a
                                  v-else-if="segment.kind === 'file'"
                                  class="message-file-link"
                                  :href="toBrowseUrl(segment.path)"
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  :title="segment.path"
                                >
                                  {{ segment.displayPath }}
                                </a>
                                <a
                                  v-else-if="segment.kind === 'url'"
                                  class="message-file-link"
                                  :href="segment.href"
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  :title="segment.href"
                                >
                                  {{ segment.value }}
                                </a>
                                <code v-else class="message-inline-code">{{ segment.value }}</code>
                              </template>
                            </th>
                          </tr>
                        </thead>
                        <tbody v-if="block.rows.length > 0">
                          <tr v-for="(row, rowIndex) in block.rows" :key="`tr-${blockIndex}-${rowIndex}`" class="message-table-body-row">
                            <td
                              v-for="(cell, cellIndex) in row"
                              :key="`td-${blockIndex}-${rowIndex}-${cellIndex}`"
                              class="message-table-cell"
                              :style="{ textAlign: block.alignments[cellIndex] ?? 'left' }"
                            >
                              <template v-for="(segment, segmentIndex) in getInlineSegments(cell)" :key="`td-seg-${blockIndex}-${rowIndex}-${cellIndex}-${segmentIndex}`">
                                <span v-if="segment.kind === 'text'">{{ segment.value }}</span>
                                <strong v-else-if="segment.kind === 'bold'" class="message-bold-text">{{ segment.value }}</strong>
                                <em v-else-if="segment.kind === 'italic'" class="message-italic-text">{{ segment.value }}</em>
                                <s v-else-if="segment.kind === 'strikethrough'" class="message-strikethrough-text">{{ segment.value }}</s>
                                <a
                                  v-else-if="segment.kind === 'file'"
                                  class="message-file-link"
                                  :href="toBrowseUrl(segment.path)"
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  :title="segment.path"
                                >
                                  {{ segment.displayPath }}
                                </a>
                                <a
                                  v-else-if="segment.kind === 'url'"
                                  class="message-file-link"
                                  :href="segment.href"
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  :title="segment.href"
                                >
                                  {{ segment.value }}
                                </a>
                                <code v-else class="message-inline-code">{{ segment.value }}</code>
                              </template>
                            </td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                    <div v-else-if="block.kind === 'codeBlock'" class="message-code-block">
                      <div class="message-code-header" v-html="renderCodeBlockHeaderToHtml(block.language, messageBlockHtmlContext)" />
                      <pre class="message-code-pre" tabindex="0"><code class="hljs" v-html="renderCachedHighlightedCodeAsHtml(block.language, block.value)"></code></pre>
                    </div>
                    <hr v-else-if="block.kind === 'thematicBreak'" class="message-divider" />
                    <p v-else-if="isMarkdownImageFailed(message, blockIndex)" class="message-text">{{ block.markdown }}</p>
                    <button
                      v-else
                      class="message-image-button"
                      type="button"
                      :aria-label="t('Open image preview')"
                      @click.stop="openImageModal(block.url)"
                    >
                      <img
                        class="message-image-preview message-markdown-image"
                        :src="block.url"
                        :alt="block.alt || t('Embedded message image')"
                        loading="lazy"
                        @error="onMarkdownImageError(message, blockIndex)"
                      />
                    </button>
                  </template>
                </div>
                <TurnSizeHint v-if="isTurnErrorMessage(message)" :error="message.text" />
                <a
                  v-if="isTurnErrorMessage(message)"
                  class="turn-error-feedback"
                  :href="feedbackMailto"
                  @click="prepareTurnErrorFeedback($event, message.text)"
                >
                  {{ t('Send feedback') }}
                </a>
              </article>

              <section v-if="readAnchoredFileChangeSummary(message)" class="file-change-summary-block file-change-summary-block-inline">
                <button
                  type="button"
                  class="cmd-row cmd-row-group cmd-compact file-change-summary-row"
                  :class="{ 'cmd-expanded': isFileChangeSummaryExpanded(message) }"
                  @click="toggleFileChangeSummary(message)"
                >
                  <span class="cmd-chevron" :class="{ 'cmd-chevron-open': isFileChangeSummaryExpanded(message) }">▶</span>
                  <span class="file-change-summary-label">
                    {{ fileChangeSummaryLabel(readAnchoredFileChangeSummary(message)) }}
                  </span>
                  <span class="file-change-summary-status">
                    <span
                      v-for="part in fileChangeSummaryStatusParts(readAnchoredFileChangeSummary(message))"
                      :key="`summary-status:${messageIdentityKey(message)}:${part.tone}:${part.label}`"
                      class="file-change-signed-count"
                      :data-tone="part.tone"
                    >
                      {{ part.label }}
                    </span>
                  </span>
                </button>
                <div class="cmd-group-wrap" :class="{ 'cmd-group-visible': isFileChangeSummaryExpanded(message) }">
                  <div class="file-change-panel-inner">
                    <ul class="file-change-list">
                      <li
                        v-for="change in readAnchoredFileChangeSummary(message)?.changes ?? []"
                        :key="`file-change:inline:${messageIdentityKey(message)}:${change.path}:${change.movedToPath || ''}`"
                        class="file-change-item"
                      >
                        <span class="file-change-badge" :data-operation="fileChangeOperationTone(change)">
                          {{ fileChangeOperationLabel(change) }}
                        </span>
                        <button
                          type="button"
                          class="file-change-path-button"
                          :title="change.path"
                          @click="openDiffViewer(readAnchoredFileChangeSummary(message), change)"
                        >
                          {{ displayFileChangePath(change.path) }}
                        </button>
                        <span v-if="change.movedToPath" class="file-change-arrow">→</span>
                        <button
                          v-if="change.movedToPath"
                          type="button"
                          class="file-change-path-button"
                          :title="change.movedToPath"
                          @click="openDiffViewer(readAnchoredFileChangeSummary(message), change)"
                        >
                          {{ displayFileChangePath(change.movedToPath) }}
                        </button>
                        <span v-if="change.addedLineCount > 0 || change.removedLineCount > 0" class="file-change-delta">
                          <span
                            v-for="part in fileChangeDeltaParts(change)"
                            :key="`change-delta:inline:${messageIdentityKey(message)}:${change.path}:${part.tone}:${part.label}`"
                            class="file-change-signed-count"
                            :data-tone="part.tone"
                          >
                            {{ part.label }}
                          </span>
                        </span>
                      </li>
                    </ul>
                    <div v-if="isFileChangeActionable(readAnchoredFileChangeSummary(message))" class="file-change-actions">
                      <p v-if="fileChangeActionErrorText(readAnchoredFileChangeSummary(message))" class="file-change-action-error">
                        {{ fileChangeActionErrorText(readAnchoredFileChangeSummary(message)) }}
                      </p>
                      <button
                        type="button"
                        class="file-change-action-button"
                        :disabled="fileChangeActionStatus(readAnchoredFileChangeSummary(message)) === 'undoing' || fileChangeActionStatus(readAnchoredFileChangeSummary(message)) === 'redoing'"
                        :title="fileChangeNextAction(readAnchoredFileChangeSummary(message)) === 'redo' ? t('Redo file changes from this turn') : t('Undo file changes from this turn')"
                        :aria-label="fileChangeNextAction(readAnchoredFileChangeSummary(message)) === 'redo' ? t('Redo file changes from this turn') : t('Undo file changes from this turn')"
                        @click="runFileChangeAction(readAnchoredFileChangeSummary(message), fileChangeNextAction(readAnchoredFileChangeSummary(message)))"
                      >
                        <IconTablerArrowBackUp
                          class="icon-svg file-change-action-icon"
                          :class="{ 'file-change-action-icon-redo': fileChangeNextAction(readAnchoredFileChangeSummary(message)) === 'redo' }"
                        />
                        {{ fileChangeActionLabel(readAnchoredFileChangeSummary(message)) }}
                      </button>
                    </div>
                  </div>
                </div>
              </section>

              <time
                v-if="messageTimestampLabel(message)"
                class="message-timestamp"
                :datetime="message.timestampIso"
              >{{ messageTimestampLabel(message) }}</time>

              <div
                v-if="showCopyResponseButton(message) || showEditMessageButton(message)"
                class="message-toolbar"
                :data-role="message.role"
              >
                <button
                  v-if="showEditMessageButton(message)"
                  type="button"
                  class="message-edit-button"
                  :aria-label="t('Edit this message')"
                  :title="t('Edit this message')"
                  @click="editMessage(messageIdentityKey(message))"
                >
                  <IconTablerFilePencil class="icon-svg message-edit-icon" />
                  <span class="message-edit-label">{{ t('Edit conversation') }}</span>
                </button>
                <span v-if="showEditMessageButton(message)" class="message-edit-scope-note">{{ t('History only; files stay unchanged. Older chats may open a new branch.') }}</span>
                <button
                  v-if="showForkResponseButton(message)"
                  type="button"
                  class="message-fork-button"
                  :aria-label="t('Fork thread from this response')"
                  :title="t('Fork thread from this response')"
                  @click="forkResponse(messageIdentityKey(message))"
                >
                  <IconTablerGitFork class="icon-svg message-fork-icon" />
                  <span class="message-fork-label">{{ t('Fork') }}</span>
                </button>
                <button
                  v-if="showCopyResponseButton(message)"
                  type="button"
                  class="message-copy-button"
                  :data-copied="copiedResponseAnchorId === messageIdentityKey(message)"
                  :aria-label="copiedResponseAnchorId === messageIdentityKey(message) ? t('Response copied') : t('Copy response')"
                  :title="copiedResponseAnchorId === messageIdentityKey(message) ? t('Response copied') : t('Copy response')"
                  @click="copyResponse(messageIdentityKey(message))"
                >
                  <IconTablerCopy class="icon-svg message-copy-icon" />
                  <span class="message-copy-label">{{ copiedResponseAnchorId === messageIdentityKey(message) ? t('Copied') : t('Copy') }}</span>
                </button>
              </div>
            </article>
          </div>
        </div>
      </li>
      </template>
      <li v-if="liveOverlay" class="conversation-item conversation-item-overlay">
        <div class="message-row">
          <div class="message-stack">
            <TurnProgressCard :overlay="liveOverlay" :load-agent-result="loadAgentResult">
              <template v-if="currentRootPlan" #plan-summary>
                <div class="turn-progress-plan-summary">
                  <button type="button" class="turn-progress-plan-link" :disabled="isLocatingPlan" @click="locateCurrentPlan">
                    <span>{{ currentRootPlan ? planSummaryLabel(currentRootPlan) : t('View current turn plan') }}</span>
                    <span v-if="currentRootPlan">{{ planCurrentStepLabel(currentRootPlan) }}</span>
                    <span class="turn-progress-plan-action">{{ isLocatingPlan ? t('Finding plan…') : t('View plan') }}</span>
                  </button>
                  <span v-if="planLocateError" class="turn-progress-plan-error" role="status">{{ planLocateError }}</span>
                </div>
              </template>
              <template #error-action>
                <a class="live-overlay-feedback" :href="feedbackMailto" @click="prepareLiveErrorFeedback($event, liveOverlay.errorText)">{{ t('Send feedback') }}</a>
              </template>
            </TurnProgressCard>
          </div>
        </div>
      </li>
      <li ref="bottomAnchorRef" class="conversation-bottom-anchor" />
    </ul>

    <button
      v-if="showJumpToLatestButton"
      type="button"
      class="jump-to-latest-button"
      :title="t('Jump to latest')"
      :aria-label="t('Jump to latest output')"
      @click="jumpToLatest"
    >
      <IconTablerArrowUp class="icon-svg jump-to-latest-icon" />
    </button>

    <div v-if="modalImageUrl.length > 0" class="image-modal-backdrop" @click="closeImageModal">
      <div class="image-modal-content" @click.stop>
        <button class="image-modal-close" type="button" :aria-label="t('Close image preview')" @click="closeImageModal">
          <IconTablerX class="icon-svg" />
        </button>
        <img class="image-modal-image" :src="modalImageUrl" :alt="t('Expanded message image')" />
      </div>
    </div>

    <div
      v-if="isFileLinkContextMenuVisible"
      ref="fileLinkContextMenuRef"
      class="file-link-context-menu"
      :style="fileLinkContextMenuStyle"
      @click.stop
    >
      <button type="button" class="file-link-context-menu-item" @click="openFileLinkContextBrowse">
        {{ t('Open link') }}
      </button>
      <button type="button" class="file-link-context-menu-item" @click="copyFileLinkContextLink">
        {{ t('Copy link') }}
      </button>
      <button
        v-if="fileLinkContextEditUrl"
        type="button"
        class="file-link-context-menu-item"
        @click="openFileLinkContextEdit"
      >
        {{ t('Edit file') }}
      </button>
    </div>

    <div v-if="activeDiffViewerChange" class="diff-viewer-backdrop" @click="closeDiffViewer">
      <div class="diff-viewer-shell" @click.stop>
        <aside v-if="!isMobile" class="diff-viewer-sidebar">
          <div class="diff-viewer-sidebar-header">
            <p class="diff-viewer-sidebar-title">{{ t('Changed files') }}</p>
            <p class="diff-viewer-sidebar-count">{{ formatFileChangeCountLabel(diffViewerChanges.length) }}</p>
          </div>
          <div class="diff-viewer-sidebar-list">
            <button
              v-for="change in diffViewerChanges"
              :key="`diff-viewer:${fileChangeKey(change)}`"
              type="button"
              class="diff-viewer-file-button"
              :data-active="fileChangeKey(change) === fileChangeKey(activeDiffViewerChange)"
              @click="selectDiffViewerChange(change)"
            >
              <span class="file-change-badge" :data-operation="fileChangeOperationTone(change)">
                {{ fileChangeOperationLabel(change) }}
              </span>
              <span class="diff-viewer-file-label">
                {{ displayFileChangePath(change.path) }}
                <template v-if="change.movedToPath"> → {{ displayFileChangePath(change.movedToPath) }}</template>
              </span>
              <span v-if="formatFileChangeDelta(change)" class="diff-viewer-file-delta">{{ formatFileChangeDelta(change) }}</span>
            </button>
          </div>
        </aside>

        <section class="diff-viewer-main">
          <div class="diff-viewer-toolbar">
            <div class="diff-viewer-title-wrap">
              <p class="diff-viewer-title">
                {{ displayFileChangePath(activeDiffViewerChange.path) }}
                <template v-if="activeDiffViewerChange.movedToPath"> → {{ displayFileChangePath(activeDiffViewerChange.movedToPath) }}</template>
              </p>
              <p class="diff-viewer-subtitle">
                {{ fileChangeOperationLabel(activeDiffViewerChange) }}
                <span v-if="formatFileChangeDelta(activeDiffViewerChange)"> · {{ formatFileChangeDelta(activeDiffViewerChange) }}</span>
              </p>
            </div>
            <div class="diff-viewer-toolbar-actions">
              <button
                v-if="isMobile"
                type="button"
                class="diff-viewer-mobile-files-button"
                @click="toggleDiffViewerFileList"
              >
                {{ formatFileChangeCountLabel(diffViewerChanges.length) }}
              </button>
              <button class="image-modal-close diff-viewer-close" type="button" :aria-label="t('Close diff viewer')" @click="closeDiffViewer">
                <IconTablerX class="icon-svg" />
              </button>
            </div>
          </div>

          <div v-if="!hasDiffViewerContent(activeDiffViewerChange)" class="diff-viewer-empty">
            <p class="diff-viewer-empty-title">{{ t('No diff available') }}</p>
            <p class="diff-viewer-empty-text">{{ t('This summary was restored from the final answer text, but the thread history does not include patch diff content for this file.') }}</p>
          </div>

          <div v-else class="diff-viewer-panel">
            <div class="diff-viewer-meta">
              <span class="diff-viewer-language">{{ inferDiffViewerLanguage(activeDiffViewerChange) || 'diff' }}</span>
            </div>
            <div class="diff-viewer-lines">
              <div
                v-for="line in activeDiffViewerLines"
                :key="line.key"
                class="diff-viewer-line"
                :data-kind="line.kind"
              >
                <span class="diff-viewer-line-number">{{ line.oldLine ?? '' }}</span>
                <span class="diff-viewer-line-number">{{ line.newLine ?? '' }}</span>
                <span class="diff-viewer-line-marker">{{ diffViewerMarker(line) }}</span>
                <code class="diff-viewer-line-code" v-html="escapeHtml(line.text) || '&nbsp;'"></code>
              </div>
            </div>
          </div>
        </section>

        <Transition name="diff-viewer-sheet">
          <div
            v-if="isMobile && isDiffViewerFileListOpen"
            class="diff-viewer-mobile-sheet-backdrop"
            @click="closeDiffViewerFileList"
          >
            <div class="diff-viewer-mobile-sheet" @click.stop>
              <div class="diff-viewer-mobile-sheet-handle" aria-hidden="true"></div>
              <div class="diff-viewer-mobile-sheet-header">
                <p class="diff-viewer-sidebar-title">{{ t('Changed files') }}</p>
                <p class="diff-viewer-sidebar-count">{{ formatFileChangeCountLabel(diffViewerChanges.length) }}</p>
              </div>
              <div class="diff-viewer-mobile-sheet-list">
                <button
                  v-for="change in diffViewerChanges"
                  :key="`diff-viewer-sheet:${fileChangeKey(change)}`"
                  type="button"
                  class="diff-viewer-file-button"
                  :data-active="fileChangeKey(change) === fileChangeKey(activeDiffViewerChange)"
                  @click="selectDiffViewerChange(change)"
                >
                  <span class="file-change-badge" :data-operation="fileChangeOperationTone(change)">
                    {{ fileChangeOperationLabel(change) }}
                  </span>
                  <span class="diff-viewer-file-label">
                    {{ displayFileChangePath(change.path) }}
                    <template v-if="change.movedToPath"> → {{ displayFileChangePath(change.movedToPath) }}</template>
                  </span>
                  <span v-if="formatFileChangeDelta(change)" class="diff-viewer-file-delta">{{ formatFileChangeDelta(change) }}</span>
                </button>
              </div>
            </div>
          </div>
        </Transition>
      </div>
    </div>
  </section>
</template>

<script lang="ts">
import type { UiMessage as ThreadConversationMessage } from '../../types/codex'

export type ThreadCommandOutputLoadStatus = 'idle' | 'loading' | 'loaded' | 'failed'

export type ThreadCommandOutputCache = {
  clear: () => void
  getStatus: (message: ThreadConversationMessage) => ThreadCommandOutputLoadStatus
  load: (threadId: string, message: ThreadConversationMessage) => Promise<void>
  readOutput: (message: ThreadConversationMessage) => string
}

const MAX_CACHED_FULL_COMMAND_OUTPUTS = 8

export function createThreadCommandOutputCache(
  loadFullOutput: (threadId: string, turnId: string, itemId: string) => Promise<string>,
): ThreadCommandOutputCache {
  const outputByIdentity = new Map<string, string>()
  const statusByIdentity = new Map<string, Exclude<ThreadCommandOutputLoadStatus, 'idle'>>()
  const promiseByIdentity = new Map<string, Promise<void>>()
  let generation = 0

  function identity(message: ThreadConversationMessage): string {
    const turnId = message.turnId?.trim() ?? ''
    return turnId ? `${turnId}\u0000${message.id}` : message.id
  }

  function getStatus(message: ThreadConversationMessage): ThreadCommandOutputLoadStatus {
    return statusByIdentity.get(identity(message)) ?? 'idle'
  }

  function readOutput(message: ThreadConversationMessage): string {
    const messageIdentity = identity(message)
    return statusByIdentity.get(messageIdentity) === 'loaded'
      ? outputByIdentity.get(messageIdentity) ?? ''
      : message.commandExecution?.aggregatedOutput ?? ''
  }

  function load(threadId: string, message: ThreadConversationMessage): Promise<void> {
    const normalizedThreadId = threadId.trim()
    const normalizedTurnId = message.turnId?.trim() ?? ''
    const normalizedItemId = message.id.trim()
    if (
      message.commandExecution?.aggregatedOutputTruncated !== true
      || !normalizedThreadId
      || !normalizedTurnId
      || !normalizedItemId
    ) {
      return Promise.resolve()
    }

    const messageIdentity = identity(message)
    const currentStatus = statusByIdentity.get(messageIdentity)
    if (currentStatus === 'loaded' || currentStatus === 'failed') return Promise.resolve()
    const existing = promiseByIdentity.get(messageIdentity)
    if (existing) return existing

    const requestGeneration = generation
    statusByIdentity.set(messageIdentity, 'loading')
    const promise = loadFullOutput(normalizedThreadId, normalizedTurnId, normalizedItemId)
      .then((output) => {
        if (generation !== requestGeneration) return
        outputByIdentity.set(messageIdentity, output)
        statusByIdentity.set(messageIdentity, 'loaded')
        while (outputByIdentity.size > MAX_CACHED_FULL_COMMAND_OUTPUTS) {
          const oldestIdentity = outputByIdentity.keys().next().value as string | undefined
          if (oldestIdentity === undefined) break
          outputByIdentity.delete(oldestIdentity)
          if (statusByIdentity.get(oldestIdentity) === 'loaded') {
            statusByIdentity.delete(oldestIdentity)
          }
        }
      })
      .catch(() => {
        if (generation !== requestGeneration) return
        statusByIdentity.set(messageIdentity, 'failed')
      })
      .finally(() => {
        if (promiseByIdentity.get(messageIdentity) === promise) {
          promiseByIdentity.delete(messageIdentity)
        }
      })
    promiseByIdentity.set(messageIdentity, promise)
    return promise
  }

  function clear(): void {
    generation += 1
    outputByIdentity.clear()
    statusByIdentity.clear()
    promiseByIdentity.clear()
  }

  return { clear, getStatus, load, readOutput }
}
</script>

<script setup lang="ts">
import { useSubagentNavigation } from '../../router/subagentNavigation'
import { planCardIdentity, planConfirmedCount, planCurrentSteps, planKind, truthfulPlanLifecycle } from './planProgress'
import { isBlockingServerRequest } from '../../serverRequests'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { UiFileChange, UiLiveOverlay, UiMessage, UiPlanLifecycle, UiPlanStep, UiRequestUserInputQuestionSummary, UiServerRequest } from '../../types/codex'
import { getFullThreadCommandOutput, updateThreadFileChanges } from '../../api/codexGateway'
import { useFeedbackDiagnostics } from '../../composables/useFeedbackDiagnostics'
import { useMobile } from '../../composables/useMobile'
import { useUiLanguage } from '../../composables/useUiLanguage'
import { copyTextToClipboard, copyTextWithSelectionFallback } from '../../utils/clipboard'

import IconTablerArrowBackUp from '../icons/IconTablerArrowBackUp.vue'
import IconChatBubble from '../icons/IconChatBubble.vue'
import IconTablerArrowUp from '../icons/IconTablerArrowUp.vue'
import IconTablerCopy from '../icons/IconTablerCopy.vue'
import IconTablerFilePencil from '../icons/IconTablerFilePencil.vue'
import IconTablerGitFork from '../icons/IconTablerGitFork.vue'
import IconTablerX from '../icons/IconTablerX.vue'
import TurnProgressCard from './TurnProgressCard.vue'
import TurnSizeHint from './TurnSizeHint.vue'
import CommandExecutionBlock from './thread-conversation/CommandExecutionBlock.vue'
import {
  normalizePathDots,
  normalizePathSeparators,
  parseFileReference,
  parseInlineSegments,
  resolveRelativePath,
} from './thread-conversation/markdownInline'
import { parseMessageBlocks } from './thread-conversation/markdownBlocks'
import {
  escapeHtml,
  normalizeCodeLanguage,
  renderCodeBlockHeaderToHtml,
  renderInlineSegmentsToHtml,
  renderListItemContentToHtml,
  renderMessageBlockToHtml,
  resolveCodeLanguageAlias,
} from './thread-conversation/markdownHtml'
import type {
  InlineSegment,
  ListItem,
  MessageBlock,
} from './thread-conversation/markdownTypes'

type HighlightJsModule = (typeof import('highlight.js/lib/common'))['default']

const expandedCommandIds = ref<Set<string>>(new Set())
const collapsedAutoCommandIds = ref<Set<string>>(new Set())
const expandedCommandGroupIds = ref<Set<string>>(new Set())
const expandedWorkedIds = ref<Set<string>>(new Set())
const expandedFileChangeSummaryIds = ref<Set<string>>(new Set())
const expandedRequestUserInputSummaryIds = ref<Set<string>>(new Set())
const PLAN_CARD_OVERRIDE_STORAGE_KEY = 'codex-web-local.plan-card-open.v1'
const PLAN_CARD_OVERRIDE_LIMIT = 200
type PlanCardManualOverride = 'expanded' | 'collapsed'

function loadPlanCardOverrides(): Record<string, PlanCardManualOverride> {
  if (typeof window === 'undefined') return {}
  try {
    const parsed = JSON.parse(window.localStorage.getItem(PLAN_CARD_OVERRIDE_STORAGE_KEY) ?? '{}') as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(
      Object.entries(parsed)
        .filter((entry): entry is [string, PlanCardManualOverride] => (
          typeof entry[0] === 'string'
          && (entry[1] === 'expanded' || entry[1] === 'collapsed')
        ))
        .slice(-PLAN_CARD_OVERRIDE_LIMIT),
    )
  } catch {
    return {}
  }
}

const planCardOverrideByIdentity = ref<Record<string, PlanCardManualOverride>>(loadPlanCardOverrides())
const activeDiffViewerSummary = ref<TurnFileChangeSummary | null>(null)
const activeDiffViewerChangeKey = ref('')
const isDiffViewerFileListOpen = ref(false)
const fileLinkContextMenuRef = ref<HTMLElement | null>(null)
const isFileLinkContextMenuVisible = ref(false)
const fileLinkContextMenuX = ref(0)
const fileLinkContextMenuY = ref(0)
const fileLinkContextBrowseUrl = ref('')
const fileLinkContextEditUrl = ref('')
const { isMobile } = useMobile()
const { t, uiLanguage } = useUiLanguage()
const { buildFeedbackMailto, feedbackMailtoBase, recordVisibleFailure } = useFeedbackDiagnostics()
const feedbackMailto = feedbackMailtoBase()

function isRequestUserInputSummaryMessage(message: UiMessage): boolean {
  return message.messageType === 'requestUserInput.summary' && Boolean(message.requestUserInputSummary)
}

function isRequestUserInputSummaryExpanded(message: UiMessage): boolean {
  return expandedRequestUserInputSummaryIds.value.has(messageIdentityKey(message))
}

function toggleRequestUserInputSummary(message: UiMessage): void {
  const identity = messageIdentityKey(message)
  const next = new Set(expandedRequestUserInputSummaryIds.value)
  if (next.has(identity)) next.delete(identity)
  else next.add(identity)
  expandedRequestUserInputSummaryIds.value = next
}

function requestUserInputSummaryCountLabel(message: UiMessage): string {
  const count = message.requestUserInputSummary?.questions.length ?? 0
  return t('{count} questions', { count })
}

function requestUserInputSummaryStatusLabel(message: UiMessage): string {
  return message.requestUserInputSummary?.status === 'answered' ? t('Answered') : t('Unanswered')
}

function requestUserInputQuestionAnswerLabel(
  question: UiRequestUserInputQuestionSummary,
  message: UiMessage,
): string {
  if (message.requestUserInputSummary?.status !== 'answered') return t('Not answered')
  if (question.isSecret) return t('Hidden answer')
  return question.answers.length > 0 ? question.answers.join(' · ') : t('No answer')
}

function prepareLiveErrorFeedback(event: MouseEvent, message: string): void {
  recordVisibleFailure(message)
  const target = event.currentTarget
  if (target instanceof HTMLAnchorElement) {
    target.href = buildFeedbackMailto()
  }
}

function prepareTurnErrorFeedback(event: MouseEvent, message: string): void {
  recordVisibleFailure(message)
  const target = event.currentTarget
  if (target instanceof HTMLAnchorElement) {
    target.href = buildFeedbackMailto()
  }
}

function parsePlanFromMessageText(text: string): { explanation: string; steps: UiPlanStep[] } | null {
  const normalized = text.replace(/\r\n/g, '\n').trim()
  if (!normalized) return null

  const steps: UiPlanStep[] = []
  const explanationLines: string[] = []

  for (const line of normalized.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) {
      if (steps.length === 0) explanationLines.push('')
      continue
    }

    const match = trimmed.match(/^[-*]\s+\[([ xX~>|-])\]\s+(.+)$/)
    if (match) {
      const marker = (match[1] ?? ' ').toLowerCase()
      let status: UiPlanStep['status'] = 'pending'
      if (marker === 'x') status = 'completed'
      if (marker === '~' || marker === '>' || marker === '-') status = 'inProgress'
      steps.push({
        step: match[2]?.trim() ?? '',
        status,
      })
      continue
    }

    explanationLines.push(trimmed)
  }

  if (steps.length === 0) return null
  return {
    explanation: explanationLines.join('\n').trim(),
    steps: steps.filter((step) => step.step.length > 0),
  }
}

function readPlanData(message: UiMessage): { explanation: string; steps: UiPlanStep[] } | null {
  if (message.plan && message.plan.steps.length > 0) {
    return {
      explanation: message.plan.explanation?.trim() ?? '',
      steps: message.plan.steps,
    }
  }
  return parsePlanFromMessageText(message.text)
}

function isCommandMessage(message: UiMessage): boolean {
  return message.messageType === 'commandExecution' && !!message.commandExecution
}

function isPlanMessage(message: UiMessage): boolean {
  return message.messageType === 'plan'
    || message.messageType === 'plan.live'
    || message.messageType === 'plan.summary'
}

function planOverrideIdentity(message: UiMessage): string {
  return planCardIdentity(props.activeThreadId, message, readPlanSteps(message))
}

function persistPlanCardOverrides(next: Record<string, PlanCardManualOverride>): void {
  const bounded = Object.fromEntries(Object.entries(next).slice(-PLAN_CARD_OVERRIDE_LIMIT))
  planCardOverrideByIdentity.value = bounded
  if (typeof window === 'undefined') return
  try { window.localStorage.setItem(PLAN_CARD_OVERRIDE_STORAGE_KEY, JSON.stringify(bounded)) } catch { /* Keep the manual choice for this page when storage is unavailable. */ }
}

function hasNewerUserTurn(message: UiMessage): boolean {
  const turnId = message.turnId?.trim() ?? ''
  if (!turnId) return false
  const overlayTurnId = props.liveOverlay?.turnProgress?.turnId?.trim() ?? ''
  if (overlayTurnId && overlayTurnId !== turnId) return true
  const messageIndex = props.messages.findIndex((candidate) => messageIdentityKey(candidate) === messageIdentityKey(message))
  for (let index = 0; index < props.messages.length; index += 1) {
    const candidate = props.messages[index]
    if (candidate.role !== 'user') continue
    const candidateTurnId = candidate.turnId?.trim() ?? ''
    if (!candidateTurnId || candidateTurnId === turnId) continue
    if (
      typeof message.turnIndex === 'number'
      && typeof candidate.turnIndex === 'number'
      && candidate.turnIndex > message.turnIndex
    ) {
      return true
    }
    if (messageIndex >= 0 && index > messageIndex) return true
  }
  return false
}

function readPlanKind(message: UiMessage) {
  return planKind(message, readPlanSteps(message))
}

function resolvedPlanLifecycle(message: UiMessage): UiPlanLifecycle {
  const turnId = message.turnId?.trim() ?? ''
  const failedTurn = Boolean(turnId && failedPlanTurnIds.value.has(turnId))
  return truthfulPlanLifecycle(message, readPlanSteps(message), failedTurn)
}

function isPlanAutomaticallyCollapsed(message: UiMessage): boolean {
  const lifecycle = resolvedPlanLifecycle(message)
  if (lifecycle === 'completed') return true
  if (lifecycle === 'failed' || lifecycle === 'interrupted' || lifecycle === 'incomplete') {
    return hasNewerUserTurn(message)
  }
  return false
}

function isPlanExpanded(message: UiMessage): boolean {
  const manualOverride = planCardOverrideByIdentity.value[planOverrideIdentity(message)]
  if (manualOverride) return manualOverride === 'expanded'
  return !isPlanAutomaticallyCollapsed(message)
}

function togglePlanExpanded(message: UiMessage): void {
  const key = planOverrideIdentity(message)
  const next = { ...planCardOverrideByIdentity.value }
  delete next[key]
  next[key] = isPlanExpanded(message) ? 'collapsed' : 'expanded'
  persistPlanCardOverrides(next)
}

function isCompletedPlanCompact(message: UiMessage): boolean {
  return readPlanKind(message) === 'checklist' && resolvedPlanLifecycle(message) === 'completed' && !isPlanExpanded(message)
}

function planCompactCountLabel(message: UiMessage): string {
  const steps = readPlanSteps(message)
  return `${planConfirmedCount(steps)}/${steps.length}`
}

function planSummaryLabel(message: UiMessage): string {
  const steps = readPlanSteps(message)
  if (readPlanKind(message) === 'proposal') return message.plan?.truncated ? t('Plan content truncated') : t('Plan details')
  if (message.plan?.truncated) return t('Shown {completed}/{total}; some steps are not shown', { completed: planConfirmedCount(steps), total: steps.length })
  return t('Confirmed {completed}/{total}', { completed: planConfirmedCount(steps), total: steps.length })
}

function planCurrentStepLabel(message: UiMessage): string {
  const steps = readPlanSteps(message)
  const lifecycle = resolvedPlanLifecycle(message)
  if (!message.plan?.truncated && steps.length > 0 && planConfirmedCount(steps) === steps.length) return t('Steps completed')
  if (lifecycle !== 'live') return planLifecycleBadge(message)
  const current = planCurrentSteps(steps)
  return current.length ? t('Current: {steps}', { steps: current.join(' · ') }) : t('Waiting for plan update')
}

function planLifecycleBadge(message: UiMessage): string {
  const lifecycle = resolvedPlanLifecycle(message)
  if (lifecycle === 'live') {
    const steps = readPlanSteps(message)
    return !message.plan?.truncated && steps.length > 0 && planConfirmedCount(steps) === steps.length ? t('Steps completed') : t('In progress')
  }
  if (lifecycle === 'completed') return readPlanKind(message) === 'proposal' ? t('Plan ready') : t('Completed')
  if (lifecycle === 'failed') return t('Failed')
  if (lifecycle === 'interrupted') return t('Interrupted')
  if (lifecycle === 'incomplete') return t('Turn ended; remaining steps unconfirmed')
  return t('Status unconfirmed')
}

function planToggleLabel(message: UiMessage): string {
  return isPlanExpanded(message) ? t('Collapse plan') : t('Expand plan')
}

function isTurnErrorMessage(message: UiMessage): boolean {
  return message.messageType === 'turnError'
}

function buildPlanMessageText(explanation: string, steps: UiPlanStep[]): string {
  const lines: string[] = []
  if (explanation.trim()) {
    lines.push(explanation.trim())
  }
  for (const step of steps) {
    const marker = step.status === 'completed' ? 'x' : step.status === 'inProgress' ? '~' : ' '
    lines.push(`- [${marker}] ${step.step}`)
  }
  return lines.join('\n').trim()
}

function showImplementPlanButton(message: UiMessage): boolean {
  return isPlanMessage(message)
    && message.messageType !== 'plan.summary'
    && readPlanKind(message) === 'proposal'
    && resolvedPlanLifecycle(message) !== 'live'
    && message.role === 'assistant'
    && Boolean(message.turnId)
}

function implementPlan(message: UiMessage): void {
  const turnId = message.turnId?.trim() ?? ''
  if (!turnId) return
  emit('implementPlan', { turnId })
}

function isFileChangeMessage(message: UiMessage): boolean {
  return message.messageType === 'fileChange'
    && message.fileChangeStatus === 'completed'
    && Array.isArray(message.fileChanges)
    && message.fileChanges.length > 0
}

function isCopyableAssistantMessage(message: UiMessage): boolean {
  return message.role === 'assistant'
    && !isCommandMessage(message)
    && message.messageType !== 'worked'
    && !(message.messageType ?? '').endsWith('.live')
}

const activeCommandMessageIdentity = computed(() => {
  for (let index = props.messages.length - 1; index >= 0; index -= 1) {
    const message = props.messages[index]
    if (message.messageType === 'commandExecution' && message.commandExecution?.status === 'inProgress') {
      return messageIdentityKey(message)
    }
  }
  return ''
})

const hasLiveAssistantText = computed(() =>
  props.messages.some((message) =>
    message.role === 'assistant' &&
    message.messageType === 'agentMessage.live' &&
    message.text.trim().length > 0,
  ),
)

const isLiveTurnRuntime = computed(() =>
  Boolean(props.liveOverlay) || activeCommandMessageIdentity.value.length > 0 || hasLiveAssistantText.value,
)

const groupedCommandsByLatestIdentity = computed<Record<string, UiMessage[]>>(() => {
  const next: Record<string, UiMessage[]> = {}
  for (let index = 0; index < props.messages.length;) {
    const message = props.messages[index]
    if (!isCommandMessage(message)) {
      index += 1
      continue
    }

    const block: UiMessage[] = [message]
    index += 1
    while (
      index < props.messages.length
      && isCommandMessage(props.messages[index])
      && areMessagesInSameTurn(message, props.messages[index])
    ) {
      block.push(props.messages[index])
      index += 1
    }

    if (block.length <= 1) continue
    const latest = block[block.length - 1]
    next[messageIdentityKey(latest)] = block.slice(0, -1)
  }
  return next
})

const hiddenGroupedCommandIds = computed(() => {
  const next = new Set<string>()
  for (const commands of Object.values(groupedCommandsByLatestIdentity.value)) {
    for (const command of commands) {
      next.add(messageIdentityKey(command))
    }
  }
  return next
})

function readPlanExplanation(message: UiMessage): string {
  return readPlanData(message)?.explanation ?? ''
}

function readPlanSteps(message: UiMessage): UiPlanStep[] {
  return readPlanData(message)?.steps ?? []
}

function planStepStatusIcon(status: UiPlanStep['status']): string {
  switch (status) {
    case 'completed':
      return '✓'
    case 'inProgress':
      return '•'
    default:
      return '○'
  }
}

function isCommandAutoExpanded(message: UiMessage): boolean {
  return !hasLiveAssistantText.value && messageIdentityKey(message) === activeCommandMessageIdentity.value
}

function isCommandExpanded(message: UiMessage): boolean {
  if (!isCommandMessage(message)) return false
  const messageIdentity = messageIdentityKey(message)
  return expandedCommandIds.value.has(messageIdentity)
    || (!collapsedAutoCommandIds.value.has(messageIdentity) && isCommandAutoExpanded(message))
}

function isCommandCompact(message: UiMessage): boolean {
  return isCommandMessage(message) && isLiveTurnRuntime.value
}

function isCommandOutputCondensed(message: UiMessage): boolean {
  return isCommandMessage(message) && (isLiveTurnRuntime.value || message.commandExecution?.status === 'inProgress')
}

function toggleCommandExpand(message: UiMessage): void {
  if (!isCommandMessage(message)) return

  const nextExpanded = new Set(expandedCommandIds.value)
  const nextCollapsedAuto = new Set(collapsedAutoCommandIds.value)
  const messageIdentity = messageIdentityKey(message)
  const isAutoExpanded = isCommandAutoExpanded(message)
  const isManuallyExpanded = nextExpanded.has(messageIdentity)
  let isOpening = false

  if (isManuallyExpanded) {
    nextExpanded.delete(messageIdentity)
    if (isAutoExpanded) nextCollapsedAuto.add(messageIdentity)
  } else if (isAutoExpanded && !nextCollapsedAuto.has(messageIdentity)) {
    nextCollapsedAuto.add(messageIdentity)
  } else {
    nextExpanded.add(messageIdentity)
    nextCollapsedAuto.delete(messageIdentity)
    isOpening = true
  }

  expandedCommandIds.value = nextExpanded
  collapsedAutoCommandIds.value = nextCollapsedAuto
  if (isOpening) ensureFullCommandOutput(message)
}

function getGroupedCommandsForLatest(message: UiMessage): UiMessage[] {
  return groupedCommandsByLatestIdentity.value[messageIdentityKey(message)] ?? []
}

function getCommandBlockForLatest(message: UiMessage): UiMessage[] {
  if (!isCommandMessage(message)) return []
  return [...getGroupedCommandsForLatest(message), message]
}

function toggleCommandGroup(message: UiMessage): void {
  const groupedCommands = getGroupedCommandsForLatest(message)
  if (groupedCommands.length === 0) return
  const next = new Set(expandedCommandGroupIds.value)
  const messageIdentity = messageIdentityKey(message)
  const isOpening = !next.has(messageIdentity)
  if (isOpening) next.add(messageIdentity)
  else next.delete(messageIdentity)
  expandedCommandGroupIds.value = next
  if (isOpening) {
    for (const command of getCommandBlockForLatest(message)) {
      if (isCommandExpanded(command)) ensureFullCommandOutput(command)
    }
  }
}

function isCommandGroupExpanded(message: UiMessage): boolean {
  return expandedCommandGroupIds.value.has(messageIdentityKey(message))
}

function commandGroupSummaryLabel(message: UiMessage): string {
  const commands = getCommandBlockForLatest(message)
  const count = commands.length
  const latestCommand = message.commandExecution?.command?.trim() || t('(command)')
  const countLabel = count === 1 ? t('1 command') : t('{count} commands', { count })
  return `${countLabel} · ${t('latest: {command}', { command: latestCommand })}`
}

function commandGroupSummaryStatus(message: UiMessage): string {
  return commandStatusLabel(message)
}

function toggleWorkedExpand(message: UiMessage): void {
  const next = new Set(expandedWorkedIds.value)
  const messageIdentity = messageIdentityKey(message)
  const isOpening = !next.has(messageIdentity)
  if (isOpening) next.add(messageIdentity)
  else next.delete(messageIdentity)
  expandedWorkedIds.value = next
  if (isOpening) {
    const workedIndex = props.messages.indexOf(message)
    for (const command of getCommandsForWorked(props.messages, workedIndex)) {
      if (isCommandExpanded(command)) ensureFullCommandOutput(command)
    }
  }
}

function isWorkedExpanded(message: UiMessage): boolean {
  return expandedWorkedIds.value.has(messageIdentityKey(message))
}

function toggleFileChangeSummary(message: UiMessage): void {
  const next = new Set(expandedFileChangeSummaryIds.value)
  const messageIdentity = messageIdentityKey(message)
  if (next.has(messageIdentity)) next.delete(messageIdentity)
  else next.add(messageIdentity)
  expandedFileChangeSummaryIds.value = next
}

function isFileChangeSummaryExpanded(message: UiMessage): boolean {
  return expandedFileChangeSummaryIds.value.has(messageIdentityKey(message))
}

function fileChangeKey(change: UiFileChange): string {
  return `${change.path}\u0000${change.movedToPath ?? ''}`
}

function openDiffViewer(summary: TurnFileChangeSummary | null, change: UiFileChange): void {
  if (!summary) return
  activeDiffViewerSummary.value = summary
  activeDiffViewerChangeKey.value = fileChangeKey(change)
  isDiffViewerFileListOpen.value = false
}

function closeDiffViewer(): void {
  activeDiffViewerSummary.value = null
  activeDiffViewerChangeKey.value = ''
  isDiffViewerFileListOpen.value = false
}

function toggleDiffViewerFileList(): void {
  isDiffViewerFileListOpen.value = !isDiffViewerFileListOpen.value
}

function closeDiffViewerFileList(): void {
  isDiffViewerFileListOpen.value = false
}

function selectDiffViewerChange(change: UiFileChange): void {
  activeDiffViewerChangeKey.value = fileChangeKey(change)
  if (isMobile.value) {
    isDiffViewerFileListOpen.value = false
  }
}

function commandStatusLabel(message: UiMessage): string {
  const ce = message.commandExecution
  if (!ce) return ''
  const compact = isCommandCompact(message)
  switch (ce.status) {
    case 'inProgress': return compact ? t('Running') : `⟳ ${t('Running')}`
    case 'completed': return ce.exitCode === 0 ? (compact ? t('Done') : `✓ ${t('Completed')}`) : t('Exit {code}', { code: ce.exitCode ?? '?' })
    case 'failed': return compact ? t('Failed') : `✗ ${t('Failed')}`
    case 'declined': return compact ? t('Declined') : `⊘ ${t('Declined')}`
    case 'interrupted': return compact ? t('Stopped') : `⊘ ${t('Interrupted')}`
    default: return ''
  }
}

function commandStatusClass(message: UiMessage): string {
  const s = message.commandExecution?.status
  if (s === 'inProgress') return 'cmd-status-running'
  if (s === 'completed' && message.commandExecution?.exitCode === 0) return 'cmd-status-ok'
  return 'cmd-status-error'
}

function pruneCommandIdSet(source: Set<string>, validIds: Set<string>): Set<string> {
  if (source.size === 0) return source
  const next = new Set<string>()
  for (const id of source) {
    if (validIds.has(id)) next.add(id)
  }
  return next.size === source.size ? source : next
}

function getCommandsForWorked(messages: UiMessage[], workedIndex: number): UiMessage[] {
  const result: UiMessage[] = []
  const workedMessage = messages[workedIndex]
  if (!workedMessage) return result
  for (let i = workedIndex - 1; i >= 0; i--) {
    const m = messages[i]
    if (m.messageType === 'commandExecution' && areMessagesInSameTurn(workedMessage, m)) result.unshift(m)
    else if (m.messageType === 'commandExecution') break
    else if (m.role === 'user' || m.messageType === 'worked') break
  }
  return result
}

const props = defineProps<{
  messages: UiMessage[]
  pendingRequests: UiServerRequest[]
  liveOverlay: UiLiveOverlay | null
  isLoading: boolean
  planPersistenceWarning?: boolean
  activeThreadId: string
  cwd: string
  hasMorePersistedAbove?: boolean
  isLoadingPersistedAbove?: boolean
  loadEarlierMessages?: (threadId: string) => Promise<void>
  loadAgentResult?: (threadId: string) => Promise<void>
}>()

const failedPlanTurnIds = computed(() => new Set(props.messages
  .filter(message => message.messageType === 'turnError')
  .map(message => message.turnId?.trim()).filter(Boolean)))
const currentRootTurnId = computed(() => {
  const progress = props.liveOverlay?.turnProgress
  if (progress?.rootThreadId && progress.rootThreadId !== props.activeThreadId) return ''
  return progress?.turnId?.trim() ?? ''
})
const currentRootPlan = computed(() => {
  const turnId = currentRootTurnId.value
  if (!turnId) return null
  return [...props.messages].reverse().find(message => (
    isPlanMessage(message) && message.turnId?.trim() === turnId && readPlanKind(message) === 'checklist'
  )) ?? null
})
const isLocatingPlan = ref(false)
const planLocateError = ref('')
async function locateCurrentPlan(): Promise<void> {
  if (isLocatingPlan.value || !currentRootPlan.value) return
  const threadId = props.activeThreadId
  const turnId = currentRootTurnId.value
  const message = currentRootPlan.value
  isLocatingPlan.value = true
  planLocateError.value = ''
  autoFollowOutput.value = false
  try {
    const identity = planOverrideIdentity(message)
    if (!isPlanExpanded(message)) persistPlanCardOverrides({ ...planCardOverrideByIdentity.value, [identity]: 'expanded' })
    await nextTick()
    if (props.activeThreadId !== threadId || currentRootTurnId.value !== turnId) return
    const card = Array.from(conversationListRef.value?.querySelectorAll<HTMLElement>('[data-plan-identity]') ?? [])
      .find(element => element.dataset.planIdentity === identity)
    if (card) {
      card.scrollIntoView({ block: 'center', behavior: 'auto' })
      card.focus({ preventScroll: true })
    } else {
      planLocateError.value = t('The current plan is not in the loaded history. Load earlier messages and try again.')
    }
  } finally {
    isLocatingPlan.value = false
  }
}

const { childHref } = useSubagentNavigation(() => props.activeThreadId)

const emit = defineEmits<{
  forkThread: [payload: { threadId: string; turnIndex?: number; turnId?: string }]
  rollback: [payload: { turnId: string }]
  implementPlan: [payload: { turnId: string }]
  respondServerRequest: [payload: { id: UiServerRequest['id']; result?: unknown; error?: { code?: number; message: string } }]
}>()

const commandOutputRenderVersion = ref(0)
const commandOutputCache = createThreadCommandOutputCache(getFullThreadCommandOutput)

function displayCommandOutput(message: UiMessage): string {
  void commandOutputRenderVersion.value
  return commandOutputCache.readOutput(message)
}

function ensureFullCommandOutput(message: UiMessage): void {
  if (message.commandExecution?.aggregatedOutputTruncated !== true) return
  if (commandOutputCache.getStatus(message) !== 'idle') return
  void commandOutputCache.load(props.activeThreadId, message).finally(() => {
    commandOutputRenderVersion.value += 1
  })
}

const conversationListRef = ref<HTMLElement | null>(null)
// Measure native scrollbar space once per resize, including Firefox and OS overlay modes.
// Keeping the inset on the content root aligns the composer without assuming a pixel width.
watch(conversationListRef, (list, _previous, onCleanup) => {
  if (!list) return
  const root = list.closest<HTMLElement>('.content-root')
  if (!root) return
  const updateInset = () => {
    const inset = `${Math.max(0, list.offsetWidth - list.clientWidth) / 2}px`
    if (root.style.getPropertyValue('--chat-scrollbar-inset') !== inset) root.style.setProperty('--chat-scrollbar-inset', inset)
  }
  const observer = new ResizeObserver(updateInset)
  observer.observe(list)
  updateInset()
  onCleanup(() => { observer.disconnect(); root.style.removeProperty('--chat-scrollbar-inset') })
}, { flush: 'post' })

const bottomAnchorRef = ref<HTMLElement | null>(null)
const modalImageUrl = ref('')
const copiedResponseAnchorId = ref('')
const fileChangeActionState = ref<Record<string, 'idle' | 'undoing' | 'redoing' | 'undone' | 'redone'>>({})
const fileChangeActionError = ref<Record<string, string>>({})
const fileChangeRedoPatchIds = ref<Record<string, string[]>>({})
const toolQuestionAnswers = ref<Record<string, string>>({})
const toolQuestionOtherAnswers = ref<Record<string, string>>({})
const mcpElicitationAnswers = ref<Record<string, string | number | boolean | string[]>>({})
const autoFollowOutput = ref(true)
const BOTTOM_THRESHOLD_PX = 16
const USER_SCROLL_INTENT_WINDOW_MS = 700
let conversationScrollFrame = 0
let bottomLockFrame = 0
let bottomLockFramesLeft = 0
let copiedMessageResetTimer: ReturnType<typeof setTimeout> | null = null
let copiedCodeBlockButton: HTMLButtonElement | null = null
let copiedCodeBlockResetTimer: ReturnType<typeof setTimeout> | null = null
let conversationScrollPromise: Promise<void> | null = null
const trackedPendingImages = new WeakSet<HTMLImageElement>()
const highlightJsModule = ref<HighlightJsModule | null>(null)
const highlightCacheVersion = ref(0)
const markdownImageFailureVersion = ref(0)
let highlightJsLoader: Promise<void> | null = null
const MESSAGE_BLOCK_CACHE_LIMIT = 300
const INLINE_SEGMENT_CACHE_LIMIT = 1200
const MARKDOWN_HTML_CACHE_LIMIT = 300
const HIGHLIGHT_HTML_CACHE_LIMIT = 250

type MessageBlockCacheEntry = {
  text: string
  cwd: string
  blocks: MessageBlock[]
}

type MarkdownHtmlCacheEntry = {
  text: string
  cwd: string
  highlightVersion: number
  html: string
}

const messageBlockCache = new Map<string, MessageBlockCacheEntry>()
const inlineSegmentCache = new Map<string, InlineSegment[]>()
const markdownHtmlCache = new Map<string, MarkdownHtmlCacheEntry>()
const highlightHtmlCache = new Map<string, string>()

function setBoundedCacheEntry<K, V>(cache: Map<K, V>, key: K, value: V, limit: number): V {
  if (cache.has(key)) cache.delete(key)
  cache.set(key, value)
  while (cache.size > limit) {
    const oldestKey = cache.keys().next().value as K | undefined
    if (oldestKey === undefined) break
    cache.delete(oldestKey)
  }
  return value
}

const LOAD_MORE_SCROLL_THRESHOLD_PX = 200

const isLoadingMore = ref(false)

const hasMoreAbove = computed(() => props.hasMorePersistedAbove === true)

const showJumpToLatestButton = computed(
  () => !autoFollowOutput.value && (props.messages.length > 0 || props.pendingRequests.length > 0 || Boolean(props.liveOverlay)),
)

function ensureHighlightJsLoaded(): Promise<void> {
  if (highlightJsModule.value) return Promise.resolve()
  if (!highlightJsLoader) {
    highlightJsLoader = import('highlight.js/lib/common')
      .then((module) => {
        highlightJsModule.value = module.default
        highlightHtmlCache.clear()
        markdownHtmlCache.clear()
        highlightCacheVersion.value += 1
      })
      .finally(() => {
        highlightJsLoader = null
      })
  }
  return highlightJsLoader
}

type ParsedToolQuestion = {
  id: string
  header: string
  question: string
  isSecret: boolean
  isOther: boolean
  options: Array<{ label: string; description: string }>
}
type McpElicitationFieldOption = {
  value: string
  label: string
}
type McpElicitationField = {
  key: string
  label: string
  description: string
  required: boolean
  kind: 'string' | 'number' | 'boolean' | 'singleEnum' | 'multiEnum'
  inputType: string
  options: McpElicitationFieldOption[]
  defaultValue: string | number | boolean | string[]
}
type TurnFileChangeSummary = {
  changes: UiFileChange[]
  sourceMessageIdentities: string[]
  source: 'assistant' | 'metadata'
  turnId: string
}
type DiffViewerLineKind = 'meta' | 'hunk' | 'add' | 'remove' | 'context'
type DiffViewerLine = {
  key: string
  kind: DiffViewerLineKind
  oldLine: number | null
  newLine: number | null
  text: string
}

function toLocalThreadUrl(value: string): string | null {
  const match = value.trim().match(/^(?:codex:\/\/threads\/|thread:\/\/)([A-Za-z0-9-]+)(?:\?hostId=local)?$/u)
  if (!match) return null
  if (typeof window === 'undefined') return `/#/thread/${match[1]}`
  const basePath = window.location.pathname.replace(/\/?$/u, '/')
  return `${window.location.origin}${basePath}#/thread/${match[1]}`
}

const markdownInlineContext = { toLocalThreadUrl }

function headingTag(level: number): string {
  const normalizedLevel = Math.min(6, Math.max(1, Math.trunc(level)))
  return `h${String(normalizedLevel)}`
}

function headingClass(level: number): string {
  switch (Math.min(6, Math.max(1, Math.trunc(level)))) {
    case 1:
      return 'message-heading-h1'
    case 2:
      return 'message-heading-h2'
    case 3:
      return 'message-heading-h3'
    case 4:
      return 'message-heading-h4'
    case 5:
      return 'message-heading-h5'
    default:
      return 'message-heading-h6'
  }
}

function planStepCopyMarker(status: UiPlanStep['status']): string {
  switch (status) {
    case 'completed':
      return '[x]'
    case 'inProgress':
      return '[~]'
    default:
      return '[ ]'
  }
}

function buildPlanCopyText(message: UiMessage): string {
  const planData = readPlanData(message)
  if (!planData) return ''

  const sections: string[] = []
  if (planData.explanation?.trim()) {
    sections.push(planData.explanation.trim())
  }

  if (planData.steps.length > 0) {
    sections.push(planData.steps.map((step) => `- ${planStepCopyMarker(step.status)} ${step.step}`.trim()).join('\n'))
  }

  return sections.join('\n\n').trim()
}

function buildCopyableMessageContent(message: UiMessage): string {
  const sections: string[] = []
  const rawTextContent = message.text.trim() || buildPlanCopyText(message)
  const textContent = isPlanMessage(message) && rawTextContent
    ? `Plan\n${rawTextContent}`
    : rawTextContent
  if (textContent) {
    sections.push(textContent)
  }

  const attachmentLines = (message.fileAttachments ?? [])
    .map((attachment) => attachment.path.trim())
    .filter((pathValue) => pathValue.length > 0)
  if (attachmentLines.length > 0) {
    sections.push(`Files:\n${attachmentLines.join('\n')}`)
  }

  const imageLines = (message.images ?? [])
    .map((imageUrl) => imageUrl.trim())
    .filter((imageUrl) => imageUrl.length > 0)
  if (imageLines.length > 0) {
    sections.push(`Images:\n${imageLines.join('\n')}`)
  }

  return sections.join('\n\n').trim()
}

const copyableResponseContentByAnchorIdentity = computed<Record<string, string>>(() => {
  const groupedResponses = new Map<string, { anchorMessageIdentity: string; parts: string[] }>()

  for (const message of props.messages) {
    if (!isCopyableAssistantMessage(message)) continue

    const content = buildCopyableMessageContent(message)
    if (!content) continue

    const responseKey = messageTurnKey(message)
    const existing = groupedResponses.get(responseKey)
    if (existing) {
      existing.anchorMessageIdentity = messageIdentityKey(message)
      existing.parts.push(content)
      continue
    }

    groupedResponses.set(responseKey, {
      anchorMessageIdentity: messageIdentityKey(message),
      parts: [content],
    })
  }

  const next: Record<string, string> = {}
  for (const response of groupedResponses.values()) {
    const content = response.parts.join('\n\n').trim()
    if (!content) continue
    next[response.anchorMessageIdentity] = content
  }

  for (const [anchorMessageIdentity, summary] of Object.entries(anchoredFileChangeSummaryByAnchorIdentity.value)) {
    if (summary.source !== 'metadata') continue
    const fileChangeCopy = buildFileChangeCopyText(summary)
    if (!fileChangeCopy) continue
    const existing = next[anchorMessageIdentity]?.trim()
    next[anchorMessageIdentity] = existing ? `${existing}\n\n${fileChangeCopy}` : fileChangeCopy
  }
  return next
})

const forkableTurnByAnchorIdentity = computed<Record<string, { turnId?: string; turnIndex?: number }>>(() => {
  const groupedTurns = new Map<string, { anchor: string; turnId?: string; turnIndex?: number }>()
  for (const message of props.messages) {
    if (!isCopyableAssistantMessage(message) || (!message.turnId && typeof message.turnIndex !== 'number')) continue
    groupedTurns.set(messageTurnKey(message), {
      anchor: messageIdentityKey(message),
      turnId: message.turnId,
      turnIndex: message.turnIndex,
    })
  }
  return Object.fromEntries([...groupedTurns.values()].map(({ anchor, ...turn }) => [anchor, turn]))
})

function showCopyResponseButton(message: UiMessage): boolean {
  return typeof copyableResponseContentByAnchorIdentity.value[messageIdentityKey(message)] === 'string'
}

function showForkResponseButton(message: UiMessage): boolean {
  return Boolean(forkableTurnByAnchorIdentity.value[messageIdentityKey(message)])
}

function messageIdentityKey(message: UiMessage): string {
  const turnId = message.turnId?.trim() ?? ''
  return turnId ? `${turnId}\u0000${message.id}` : message.id
}

function messageTurnKey(message: UiMessage): string {
  const turnId = message.turnId?.trim() ?? ''
  if (turnId) return `turn-id:${turnId}`
  if (typeof message.turnIndex === 'number') return `turn-index:${message.turnIndex}`
  return `message:${message.id}`
}

function areMessagesInSameTurn(first: UiMessage, second: UiMessage): boolean {
  const firstTurnId = first.turnId?.trim() ?? ''
  const secondTurnId = second.turnId?.trim() ?? ''
  if (firstTurnId || secondTurnId) return Boolean(firstTurnId) && firstTurnId === secondTurnId

  const firstTurnIndex = first.turnIndex
  const secondTurnIndex = second.turnIndex
  if (typeof firstTurnIndex === 'number' || typeof secondTurnIndex === 'number') {
    return typeof firstTurnIndex === 'number' && firstTurnIndex === secondTurnIndex
  }

  // Old legacy payloads may have neither field; preserve their contiguous grouping behavior.
  return true
}

function mergeFileChangeDiff(first: string, second: string): string {
  if (!first) return second
  if (!second || first === second) return first
  return `${first}\n${second}`.trim()
}

function mergeFileChangeEntry(first: UiFileChange, second: UiFileChange): UiFileChange {
  const operation = first.operation === 'add' || second.operation === 'add'
    ? 'add'
    : first.operation === 'delete' || second.operation === 'delete'
      ? 'delete'
      : 'update'
  return {
    path: second.path || first.path,
    operation,
    movedToPath: second.movedToPath ?? first.movedToPath ?? null,
    diff: mergeFileChangeDiff(first.diff, second.diff),
    addedLineCount: first.addedLineCount + second.addedLineCount,
    removedLineCount: first.removedLineCount + second.removedLineCount,
  }
}

function compareFileChanges(first: UiFileChange, second: UiFileChange): number {
  const firstRank = first.operation === 'add' ? 0 : first.operation === 'update' ? 1 : 2
  const secondRank = second.operation === 'add' ? 0 : second.operation === 'update' ? 1 : 2
  if (firstRank !== secondRank) return firstRank - secondRank
  const firstPath = `${first.path}\u0000${first.movedToPath ?? ''}`
  const secondPath = `${second.path}\u0000${second.movedToPath ?? ''}`
  return firstPath.localeCompare(secondPath)
}

function aggregateFileChanges(changes: UiFileChange[]): UiFileChange[] {
  const byPath = new Map<string, UiFileChange>()
  for (const change of changes) {
    const key = `${change.path}\u0000${change.movedToPath ?? ''}`
    const previous = byPath.get(key)
    byPath.set(key, previous ? mergeFileChangeEntry(previous, change) : { ...change })
  }
  return Array.from(byPath.values()).sort(compareFileChanges)
}

const anchoredFileChangeSummaryByAnchorIdentity = computed<Record<string, TurnFileChangeSummary>>(() => {
  const assistantAnchorIdentityByTurnKey = new Map<string, string>()
  const assistantSummaryByAnchorIdentity = new Map<string, TurnFileChangeSummary>()
  const fileChangeMessagesByTurnKey = new Map<string, UiMessage[]>()

  for (const message of props.messages) {
    if (isCopyableAssistantMessage(message)) {
      const messageIdentity = messageIdentityKey(message)
      assistantAnchorIdentityByTurnKey.set(messageTurnKey(message), messageIdentity)
      if (Array.isArray(message.fileChanges) && message.fileChanges.length > 0) {
        assistantSummaryByAnchorIdentity.set(messageIdentity, {
          changes: aggregateFileChanges(message.fileChanges),
          sourceMessageIdentities: [],
          source: 'assistant',
          turnId: message.turnId ?? '',
        })
      }
    }

    if (!isFileChangeMessage(message)) continue
    const turnKey = messageTurnKey(message)
    const current = fileChangeMessagesByTurnKey.get(turnKey)
    if (current) current.push(message)
    else fileChangeMessagesByTurnKey.set(turnKey, [message])
  }

  const summaries: Record<string, TurnFileChangeSummary> = {}
  for (const [turnKey, messages] of fileChangeMessagesByTurnKey.entries()) {
    const anchorIdentity = assistantAnchorIdentityByTurnKey.get(turnKey)
    if (!anchorIdentity) continue
    const assistantTurnId = assistantSummaryByAnchorIdentity.get(anchorIdentity)?.turnId ?? ''
    summaries[anchorIdentity] = {
      changes: aggregateFileChanges(messages.flatMap((message) => message.fileChanges ?? [])),
      sourceMessageIdentities: messages.map(messageIdentityKey),
      source: 'metadata',
      turnId: messages.find((message) => typeof message.turnId === 'string' && message.turnId.length > 0)?.turnId ?? assistantTurnId,
    }
  }

  for (const [anchorIdentity, summary] of assistantSummaryByAnchorIdentity.entries()) {
    if (!summaries[anchorIdentity]) {
      summaries[anchorIdentity] = summary
    }
  }

  return summaries
})

const standaloneFileChangeSummaryByMessageIdentity = computed<Record<string, TurnFileChangeSummary>>(() => {
  const assistantAnchorIdentityByTurnKey = new Map<string, string>()
  const fileChangeMessagesByTurnKey = new Map<string, UiMessage[]>()

  for (const message of props.messages) {
    if (isCopyableAssistantMessage(message)) {
      assistantAnchorIdentityByTurnKey.set(messageTurnKey(message), messageIdentityKey(message))
    }

    if (!isFileChangeMessage(message)) continue
    const turnKey = messageTurnKey(message)
    const current = fileChangeMessagesByTurnKey.get(turnKey)
    if (current) current.push(message)
    else fileChangeMessagesByTurnKey.set(turnKey, [message])
  }

  const summaries: Record<string, TurnFileChangeSummary> = {}
  for (const [turnKey, messages] of fileChangeMessagesByTurnKey.entries()) {
    if (assistantAnchorIdentityByTurnKey.has(turnKey)) continue
    const visibleMessage = messages[messages.length - 1]
    if (!visibleMessage) continue
    summaries[messageIdentityKey(visibleMessage)] = {
      changes: aggregateFileChanges(messages.flatMap((message) => message.fileChanges ?? [])),
      sourceMessageIdentities: messages.map(messageIdentityKey),
      source: 'metadata',
      turnId: visibleMessage.turnId ?? messages.find((message) => typeof message.turnId === 'string' && message.turnId.length > 0)?.turnId ?? '',
    }
  }

  return summaries
})

const hiddenFileChangeMessageIds = computed(() => {
  const next = new Set<string>()
  for (const summary of Object.values(anchoredFileChangeSummaryByAnchorIdentity.value)) {
    for (const messageIdentity of summary.sourceMessageIdentities) {
      next.add(messageIdentity)
    }
  }
  for (const [messageIdentity, summary] of Object.entries(standaloneFileChangeSummaryByMessageIdentity.value)) {
    for (const sourceMessageIdentity of summary.sourceMessageIdentities) {
      if (sourceMessageIdentity !== messageIdentity) {
        next.add(sourceMessageIdentity)
      }
    }
  }
  return next
})

function readAnchoredFileChangeSummary(message: UiMessage): TurnFileChangeSummary | null {
  return anchoredFileChangeSummaryByAnchorIdentity.value[messageIdentityKey(message)] ?? null
}

function readStandaloneFileChangeSummary(message: UiMessage): TurnFileChangeSummary | null {
  return standaloneFileChangeSummaryByMessageIdentity.value[messageIdentityKey(message)] ?? null
}

function fileChangeActionKey(summary: TurnFileChangeSummary | null): string {
  return summary?.turnId && props.activeThreadId ? `thread:${props.activeThreadId}:turn:${summary.turnId}` : ''
}

function isFileChangeActionable(summary: TurnFileChangeSummary | null): boolean {
  return fileChangeActionKey(summary).length > 0
}

function fileChangeActionStatus(summary: TurnFileChangeSummary | null): 'idle' | 'undoing' | 'redoing' | 'undone' | 'redone' {
  const key = fileChangeActionKey(summary)
  return key ? fileChangeActionState.value[key] ?? 'idle' : 'idle'
}

function fileChangeActionErrorText(summary: TurnFileChangeSummary | null): string {
  const key = fileChangeActionKey(summary)
  return key ? fileChangeActionError.value[key] ?? '' : ''
}

function fileChangeNextAction(summary: TurnFileChangeSummary | null): 'undo' | 'redo' {
  const status = fileChangeActionStatus(summary)
  return status === 'undone' || status === 'redoing' ? 'redo' : 'undo'
}

function fileChangeActionLabel(summary: TurnFileChangeSummary | null): string {
  const status = fileChangeActionStatus(summary)
  if (status === 'undoing') return t('Undoing')
  if (status === 'redoing') return t('Redoing')
  return fileChangeNextAction(summary) === 'redo' ? t('Redo') : t('Undo')
}

async function runFileChangeAction(summary: TurnFileChangeSummary | null, action: 'undo' | 'redo'): Promise<void> {
  const key = fileChangeActionKey(summary)
  if (!summary || !key || !props.activeThreadId || !props.cwd) return
  const previousState = fileChangeActionStatus(summary)
  const pendingState = action === 'undo' ? 'undoing' : 'redoing'
  fileChangeActionState.value = { ...fileChangeActionState.value, [key]: pendingState }
  fileChangeActionError.value = { ...fileChangeActionError.value, [key]: '' }

  let result: Awaited<ReturnType<typeof updateThreadFileChanges>>
  try {
    const patchIds = fileChangeRedoPatchIds.value[key] ?? []
    result = await updateThreadFileChanges(
      props.activeThreadId,
      summary.turnId,
      props.cwd,
      action,
      patchIds.length > 0 ? patchIds : undefined,
      'single_turn',
    )
  } catch (error) {
    fileChangeActionState.value = { ...fileChangeActionState.value, [key]: previousState }
    fileChangeActionError.value = {
      ...fileChangeActionError.value,
      [key]: error instanceof Error ? error.message : t('Failed to update file changes.'),
    }
    return
  }

  if (result.errors.length > 0) {
    if (action === 'undo') {
      fileChangeRedoPatchIds.value = { ...fileChangeRedoPatchIds.value, [key]: result.revertedPatchIds ?? [] }
      fileChangeActionState.value = { ...fileChangeActionState.value, [key]: 'undone' }
    } else {
      if ((result.appliedPatchIds ?? []).length > 0) {
        fileChangeRedoPatchIds.value = { ...fileChangeRedoPatchIds.value, [key]: result.appliedPatchIds ?? [] }
      }
      fileChangeActionState.value = { ...fileChangeActionState.value, [key]: 'undone' }
    }
    fileChangeActionError.value = { ...fileChangeActionError.value, [key]: result.errors.join('; ') }
    return
  }

  if (action === 'undo') {
    fileChangeRedoPatchIds.value = { ...fileChangeRedoPatchIds.value, [key]: result.revertedPatchIds ?? [] }
    fileChangeActionState.value = { ...fileChangeActionState.value, [key]: 'undone' }
  } else {
    fileChangeRedoPatchIds.value = { ...fileChangeRedoPatchIds.value, [key]: result.appliedPatchIds ?? [] }
    fileChangeActionState.value = { ...fileChangeActionState.value, [key]: 'redone' }
  }
}

function fileChangeOperationLabel(change: UiFileChange): string {
  if (change.operation === 'update' && change.movedToPath) {
    return change.addedLineCount > 0 || change.removedLineCount > 0 ? t('Moved + edited') : t('Moved')
  }
  if (change.operation === 'add') return t('Added')
  if (change.operation === 'delete') return t('Deleted')
  return t('Edited')
}

function fileChangeOperationTone(change: UiFileChange): 'add' | 'delete' | 'update' | 'move' {
  if (change.operation === 'update' && change.movedToPath) return 'move'
  return change.operation
}

function formatFileChangeDelta(change: UiFileChange): string {
  const parts: string[] = []
  if (change.addedLineCount > 0) parts.push(`+${change.addedLineCount}`)
  if (change.removedLineCount > 0) parts.push(`-${change.removedLineCount}`)
  return parts.join(' ')
}

type FileChangeDeltaTone = 'add' | 'remove' | 'neutral'

type FileChangeDeltaPart = {
  tone: FileChangeDeltaTone
  label: string
}

function buildFileChangeDeltaParts(addedCount: number, removedCount: number, fallbackLabel = ''): FileChangeDeltaPart[] {
  const parts: FileChangeDeltaPart[] = []
  if (addedCount > 0) parts.push({ tone: 'add', label: `+${addedCount}` })
  if (removedCount > 0) parts.push({ tone: 'remove', label: `-${removedCount}` })
  if (parts.length > 0) return parts
  return fallbackLabel ? [{ tone: 'neutral', label: fallbackLabel }] : []
}

function fileChangeDeltaParts(change: UiFileChange): FileChangeDeltaPart[] {
  return buildFileChangeDeltaParts(change.addedLineCount, change.removedLineCount)
}

function formatFileChangeCountLabel(count: number): string {
  return t(count === 1 ? '1 file changed' : '{count} files changed', { count })
}

function summarizeFileChangeKinds(summary: TurnFileChangeSummary | null): string {
  if (!summary || summary.changes.length === 0) return ''
  let added = 0
  let deleted = 0
  let edited = 0
  let moved = 0

  for (const change of summary.changes) {
    if (change.operation === 'add') {
      added += 1
      continue
    }
    if (change.operation === 'delete') {
      deleted += 1
      continue
    }
    if (change.movedToPath) {
      moved += 1
      continue
    }
    edited += 1
  }

  const parts: string[] = []
  if (edited > 0) parts.push(t('{count} edited', { count: edited }))
  if (added > 0) parts.push(t('{count} added', { count: added }))
  if (deleted > 0) parts.push(t('{count} deleted', { count: deleted }))
  if (moved > 0) parts.push(t('{count} moved', { count: moved }))
  return parts.join(', ')
}

function fileChangeSummaryLabel(summary: TurnFileChangeSummary | null): string {
  if (!summary || summary.changes.length === 0) return t('Modified files')
  const countLabel = formatFileChangeCountLabel(summary.changes.length)
  const kindSummary = summarizeFileChangeKinds(summary)
  return kindSummary ? `${countLabel} · ${kindSummary}` : countLabel
}

function fileChangeSummaryStatusParts(summary: TurnFileChangeSummary | null): FileChangeDeltaPart[] {
  if (!summary || summary.changes.length === 0) return []
  const totalAdded = summary.changes.reduce((sum, change) => sum + change.addedLineCount, 0)
  const totalRemoved = summary.changes.reduce((sum, change) => sum + change.removedLineCount, 0)
  const fallbackLabel = summary.changes.some((change) => change.movedToPath) ? t('Moved') : t('Ready')
  return buildFileChangeDeltaParts(totalAdded, totalRemoved, fallbackLabel)
}

function displayFileChangePath(pathValue: string): string {
  const resolved = resolveRelativePath(pathValue, props.cwd)
  const normalizedCwd = normalizePathDots(normalizePathSeparators(props.cwd.trim()))
  const normalizedResolved = normalizePathDots(normalizePathSeparators(resolved))
  if (normalizedCwd && normalizedResolved.startsWith(`${normalizedCwd}/`)) {
    return normalizedResolved.slice(normalizedCwd.length + 1)
  }
  return pathValue
}

function buildFileChangeCopyText(summary: TurnFileChangeSummary | null): string {
  if (!summary || summary.changes.length === 0) return ''
  const lines = summary.changes.map((change) => {
    const pathLabel = displayFileChangePath(change.path)
    const movedLabel = change.movedToPath ? ` -> ${displayFileChangePath(change.movedToPath)}` : ''
    const delta = formatFileChangeDelta(change)
    return `- ${fileChangeOperationLabel(change)}: ${pathLabel}${movedLabel}${delta ? ` (${delta})` : ''}`
  })
  return `Modified files:\n${lines.join('\n')}`.trim()
}

const diffViewerChanges = computed<UiFileChange[]>(() => activeDiffViewerSummary.value?.changes ?? [])

const activeDiffViewerChange = computed<UiFileChange | null>(() => {
  const changes = diffViewerChanges.value
  if (changes.length === 0) return null
  return changes.find((change) => fileChangeKey(change) === activeDiffViewerChangeKey.value) ?? changes[0]
})

function inferDiffViewerLanguage(change: UiFileChange): string {
  const targetPath = change.movedToPath || change.path
  const extension = targetPath.split('.').pop()?.toLowerCase() ?? ''
  return resolveCodeLanguageAlias(extension)
}

function hasStructuredUnifiedDiff(change: UiFileChange): boolean {
  return change.operation === 'update' && /^diff --git |^@@ |^--- |^\+\+\+ |^[ +-]|^\*\*\* (Move to:|End of File)/mu.test(change.diff)
}

function buildSyntheticDiffLines(change: UiFileChange): DiffViewerLine[] {
  const normalized = change.diff.replace(/\r\n/g, '\n')
  const lines = normalized.length > 0 ? normalized.split('\n') : []
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop()
  }
  return lines.map((line, index) => ({
    key: `${fileChangeKey(change)}:synthetic:${index}`,
    kind: change.operation === 'delete' ? 'remove' : 'add',
    oldLine: change.operation === 'delete' ? index + 1 : null,
    newLine: change.operation === 'delete' ? null : index + 1,
    text: line,
  }))
}

function buildUnifiedDiffLines(change: UiFileChange): DiffViewerLine[] {
  const normalized = change.diff.replace(/\r\n/g, '\n')
  const lines = normalized.length > 0 ? normalized.split('\n') : []
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop()
  }

  const output: DiffViewerLine[] = []
  let oldLine = 0
  let newLine = 0

  for (const [index, line] of lines.entries()) {
    const hunkMatch = line.match(/^@@\s+-(\d+)(?:,\d+)?\s+\+(\d+)(?:,\d+)?\s+@@/u)
    if (hunkMatch) {
      oldLine = Number(hunkMatch[1])
      newLine = Number(hunkMatch[2])
      output.push({
        key: `${fileChangeKey(change)}:hunk:${index}`,
        kind: 'hunk',
        oldLine: null,
        newLine: null,
        text: line,
      })
      continue
    }

    if (line.startsWith('+') && !line.startsWith('+++')) {
      output.push({
        key: `${fileChangeKey(change)}:add:${index}`,
        kind: 'add',
        oldLine: null,
        newLine,
        text: line.slice(1),
      })
      newLine += 1
      continue
    }

    if (line.startsWith('-') && !line.startsWith('---')) {
      output.push({
        key: `${fileChangeKey(change)}:remove:${index}`,
        kind: 'remove',
        oldLine,
        newLine: null,
        text: line.slice(1),
      })
      oldLine += 1
      continue
    }

    if (line.startsWith(' ')) {
      output.push({
        key: `${fileChangeKey(change)}:context:${index}`,
        kind: 'context',
        oldLine,
        newLine,
        text: line.slice(1),
      })
      oldLine += 1
      newLine += 1
      continue
    }

    output.push({
      key: `${fileChangeKey(change)}:meta:${index}`,
      kind: 'meta',
      oldLine: null,
      newLine: null,
      text: line,
    })
  }

  return output
}

function buildDiffViewerLines(change: UiFileChange | null): DiffViewerLine[] {
  if (!change || !change.diff.trim()) return []
  if (hasStructuredUnifiedDiff(change)) {
    return buildUnifiedDiffLines(change)
  }
  return buildSyntheticDiffLines(change)
}

const activeDiffViewerLines = computed<DiffViewerLine[]>(() => buildDiffViewerLines(activeDiffViewerChange.value))

function hasDiffViewerContent(change: UiFileChange | null): boolean {
  return Boolean(change?.diff.trim())
}

function diffViewerMarker(line: DiffViewerLine): string {
  if (line.kind === 'add') return '+'
  if (line.kind === 'remove') return '-'
  if (line.kind === 'hunk') return '@@'
  return ''
}

async function copyResponse(anchorMessageIdentity: string): Promise<void> {
  const content = copyableResponseContentByAnchorIdentity.value[anchorMessageIdentity] ?? ''
  if (!content) return

  let copied = false
  try {
    await copyTextToClipboard(content)
    copied = true
  } catch {
    copied = false
  }

  if (!copied) {
    copied = copyTextWithSelectionFallback(content)
  }

  if (!copied) return

  copiedResponseAnchorId.value = anchorMessageIdentity
  if (copiedMessageResetTimer) {
    clearTimeout(copiedMessageResetTimer)
  }
  copiedMessageResetTimer = setTimeout(() => {
    if (copiedResponseAnchorId.value === anchorMessageIdentity) {
      copiedResponseAnchorId.value = ''
    }
    copiedMessageResetTimer = null
  }, 1800)
}

function resetCodeBlockCopyButton(button: HTMLButtonElement): void {
  const copyLabel = button.dataset.copyLabel ?? t('Copy')
  button.dataset.copied = 'false'
  button.setAttribute('aria-label', copyLabel)
  button.setAttribute('title', copyLabel)
  const label = button.querySelector<HTMLElement>('.message-code-copy-label')
  if (label) label.textContent = copyLabel
}

function showCodeBlockCopied(button: HTMLButtonElement): void {
  if (copiedCodeBlockButton && copiedCodeBlockButton !== button) {
    resetCodeBlockCopyButton(copiedCodeBlockButton)
  }
  if (copiedCodeBlockResetTimer) {
    clearTimeout(copiedCodeBlockResetTimer)
  }

  const copiedLabel = button.dataset.copiedLabel ?? t('Copied')
  button.dataset.copied = 'true'
  button.setAttribute('aria-label', copiedLabel)
  button.setAttribute('title', copiedLabel)
  const label = button.querySelector<HTMLElement>('.message-code-copy-label')
  if (label) label.textContent = copiedLabel

  copiedCodeBlockButton = button
  copiedCodeBlockResetTimer = setTimeout(() => {
    if (copiedCodeBlockButton === button) {
      resetCodeBlockCopyButton(button)
      copiedCodeBlockButton = null
    }
    copiedCodeBlockResetTimer = null
  }, 1800)
}

async function copyCodeBlock(value: string, button: HTMLButtonElement): Promise<void> {
  let copied = false
  try {
    await copyTextToClipboard(value)
    copied = true
  } catch {
    copied = copyTextWithSelectionFallback(value)
  }
  if (copied) showCodeBlockCopied(button)
}


function forkResponse(anchorMessageIdentity: string): void {
  const turn = forkableTurnByAnchorIdentity.value[anchorMessageIdentity]
  if (!turn) return
  if (!props.activeThreadId) return
  emit('forkThread', {
    threadId: props.activeThreadId,
    ...turn,
  })
}

const editableTurnIdByMessageIdentity = computed<Record<string, string>>(() => {
  const next: Record<string, string> = {}
  for (const message of props.messages) {
    if (message.role !== 'user') continue
    const turnId = typeof message.turnId === 'string' && message.turnId.length > 0 ? message.turnId : ''
    if (!turnId || message.text.trim().length === 0) continue
    next[messageIdentityKey(message)] = turnId
  }
  return next
})

function showEditMessageButton(message: UiMessage): boolean {
  return typeof editableTurnIdByMessageIdentity.value[messageIdentityKey(message)] === 'string'
}

function editMessage(messageIdentity: string): void {
  const turnId = editableTurnIdByMessageIdentity.value[messageIdentity]
  if (!turnId) return
  emit('rollback', { turnId })
}

function getInlineSegments(text: string): InlineSegment[] {
  const cached = inlineSegmentCache.get(text)
  if (cached) {
    inlineSegmentCache.delete(text)
    inlineSegmentCache.set(text, cached)
    return cached
  }
  return setBoundedCacheEntry(
    inlineSegmentCache,
    text,
    parseInlineSegments(text, markdownInlineContext),
    INLINE_SEGMENT_CACHE_LIMIT,
  )
}

function toBrowseUrl(pathValue: string): string {
  const normalized = pathValue.trim()
  if (!normalized) return '#'
  const looksLikeAbsolutePath = (candidate: string): boolean => (
    candidate.startsWith('/') || /^[A-Za-z]:[\\/]/u.test(candidate)
  )

  const parsed = parseFileReference(normalized)
  const candidatePath = parsed?.path ?? normalized
  const resolved = resolveRelativePath(candidatePath, props.cwd)

  if (looksLikeAbsolutePath(resolved)) {
    const normalizedResolved = resolved.startsWith('/') ? resolved : `/${resolved}`
    return `/codex-local-browse${encodeURI(normalizedResolved)}`
  }

  return '#'
}

const fileLinkContextMenuStyle = computed(() => ({
  left: `${String(fileLinkContextMenuX.value)}px`,
  top: `${String(fileLinkContextMenuY.value)}px`,
}))

function toEditUrlFromBrowseHref(href: string): string {
  const normalizedHref = href.trim()
  if (!normalizedHref) return ''
  try {
    const resolved = new URL(normalizedHref, window.location.href)
    if (!resolved.pathname.startsWith('/codex-local-browse')) return ''
    const editPath = `/codex-local-edit${resolved.pathname.slice('/codex-local-browse'.length)}`
    return `${editPath}${resolved.search}${resolved.hash}`
  } catch {
    return ''
  }
}

function onConversationContextMenu(event: MouseEvent): void {
  const target = event.target
  if (!(target instanceof Element)) return

  const anchor = target.closest('a.message-file-link')
  if (!(anchor instanceof HTMLAnchorElement)) return

  const href = (anchor.getAttribute('href') ?? '').trim()
  if (!href || href === '#') return

  event.preventDefault()
  event.stopPropagation()

  fileLinkContextBrowseUrl.value = href
  fileLinkContextEditUrl.value = toEditUrlFromBrowseHref(href)
  fileLinkContextMenuX.value = event.clientX
  fileLinkContextMenuY.value = event.clientY
  isFileLinkContextMenuVisible.value = true
}

function closeFileLinkContextMenu(): void {
  if (!isFileLinkContextMenuVisible.value) return
  isFileLinkContextMenuVisible.value = false
}

function openFileLinkContextBrowse(): void {
  const href = fileLinkContextBrowseUrl.value
  closeFileLinkContextMenu()
  if (!href || href === '#') return
  window.open(href, '_blank', 'noopener,noreferrer')
}

function openFileLinkContextEdit(): void {
  const href = fileLinkContextEditUrl.value
  closeFileLinkContextMenu()
  if (!href || href === '#') return
  window.open(href, '_blank', 'noopener,noreferrer')
}

async function copyFileLinkContextLink(): Promise<void> {
  const href = fileLinkContextBrowseUrl.value
  closeFileLinkContextMenu()
  if (!href || href === '#') return

  try {
    await copyTextToClipboard(href)
  } catch {
    // Clipboard writes can be blocked by browser permissions; keep the context action best-effort.
  }
}

function onWindowPointerDownForFileLinkContextMenu(event: PointerEvent): void {
  if (!isFileLinkContextMenuVisible.value) return
  const menu = fileLinkContextMenuRef.value
  if (!menu) {
    closeFileLinkContextMenu()
    return
  }
  const target = event.target
  if (target instanceof Node && menu.contains(target)) return
  closeFileLinkContextMenu()
}

function onWindowBlurForFileLinkContextMenu(): void {
  closeFileLinkContextMenu()
}

function onWindowKeydownForFileLinkContextMenu(event: KeyboardEvent): void {
  if (event.key !== 'Escape') return
  closeFileLinkContextMenu()
}

function getMessageBlocks(message: UiMessage): MessageBlock[] {
  const messageIdentity = messageIdentityKey(message)
  const cached = messageBlockCache.get(messageIdentity)
  if (cached && cached.text === message.text && cached.cwd === props.cwd) {
    messageBlockCache.delete(messageIdentity)
    messageBlockCache.set(messageIdentity, cached)
    return cached.blocks
  }
  const blocks = parseMessageBlocks(message.text)
  return setBoundedCacheEntry(
    messageBlockCache,
    messageIdentity,
    { text: message.text, cwd: props.cwd, blocks },
    MESSAGE_BLOCK_CACHE_LIMIT,
  ).blocks
}

function renderHighlightedCodeAsHtmlUncached(language: string, value: string): string {
  const normalizedLanguage = normalizeCodeLanguage(language)
  if (!normalizedLanguage) return escapeHtml(value)
  const highlighter = highlightJsModule.value
  if (!highlighter) return escapeHtml(value)

  try {
    if (highlighter.getLanguage(normalizedLanguage)) {
      return highlighter.highlight(value, {
        language: normalizedLanguage,
        ignoreIllegals: true,
      }).value
    }
  } catch {
    // Fall back to plain escaped code when highlighting fails.
  }

  return escapeHtml(value)
}

function renderCachedHighlightedCodeAsHtml(language: string, value: string): string {
  const cacheKey = `${highlightCacheVersion.value}\u0000${normalizeCodeLanguage(language)}\u0000${language}\u0000${value}`
  const cached = highlightHtmlCache.get(cacheKey)
  if (cached !== undefined) {
    highlightHtmlCache.delete(cacheKey)
    highlightHtmlCache.set(cacheKey, cached)
    return cached
  }
  return setBoundedCacheEntry(
    highlightHtmlCache,
    cacheKey,
    renderHighlightedCodeAsHtmlUncached(language, value),
    HIGHLIGHT_HTML_CACHE_LIMIT,
  )
}

const inlineHtmlContext = { toBrowseUrl }

function renderInlineSegmentsAsHtml(text: string): string {
  return renderInlineSegmentsToHtml(getInlineSegments(text), inlineHtmlContext)
}

const messageBlockHtmlContext = {
  renderInlineSegmentsAsHtml,
  renderHighlightedCodeAsHtml: renderCachedHighlightedCodeAsHtml,
  copyCodeLabel: () => t('Copy'),
  copiedCodeLabel: () => t('Copied'),
  wrapCodeLabel: () => t('Wrap lines'),
  unwrapCodeLabel: () => t('Unwrap lines'),
  plainCodeLabel: () => t('Code'),
}

function renderListItemContentAsHtml(item: ListItem): string {
  return renderListItemContentToHtml(item, messageBlockHtmlContext)
}

function renderMessageBlockAsHtml(block: MessageBlock): string {
  return renderMessageBlockToHtml(block, messageBlockHtmlContext)
}

function renderMarkdownBlocksAsHtml(text: string): string {
  const cacheKey = `${props.cwd}\u0000${uiLanguage.value}\u0000${highlightCacheVersion.value}\u0000${text}`
  const cached = markdownHtmlCache.get(cacheKey)
  if (cached && cached.text === text && cached.cwd === props.cwd && cached.highlightVersion === highlightCacheVersion.value) {
    markdownHtmlCache.delete(cacheKey)
    markdownHtmlCache.set(cacheKey, cached)
    return cached.html
  }
  const html = parseMessageBlocks(text)
    .map((block) => renderMessageBlockAsHtml(block))
    .join('')
  return setBoundedCacheEntry(
    markdownHtmlCache,
    cacheKey,
    {
      text,
      cwd: props.cwd,
      highlightVersion: highlightCacheVersion.value,
      html,
    },
    MARKDOWN_HTML_CACHE_LIMIT,
  ).html
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function messageTimestampLabel(message: UiMessage): string {
  if (message.role !== 'user' && message.role !== 'assistant') return ''
  if (!message.timestampIso) return ''
  const date = new Date(message.timestampIso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function readRequestReason(request: UiServerRequest): string {
  const params = asRecord(request.params)
  const reason = typeof params?.reason === 'string' ? params.reason.trim() : ''
  if (reason) return reason
  const message = typeof params?.message === 'string' ? params.message.trim() : ''
  if (message) return message
  return typeof params?.prompt === 'string' ? params.prompt.trim() : ''
}

function requestDisplayTitle(request: UiServerRequest): string {
  if (request.method === 'item/commandExecution/requestApproval') return t('Command approval required')
  if (request.method === 'item/fileChange/requestApproval') return t('File change approval required')
  if (request.method === 'item/permissions/requestApproval') return t('Permissions approval required')
  if (request.method === 'mcpServer/elicitation/request') return t('MCP server input required')
  if (request.method === 'item/tool/requestUserInput') return t(isBlockingServerRequest(request) ? 'Input required' : 'Optional input · task continues')
  if (request.method === 'item/tool/call') return t('Tool call waiting for response')
  return request.method
}

function readMcpElicitationServerName(request: UiServerRequest): string {
  const params = asRecord(request.params)
  return typeof params?.serverName === 'string' ? params.serverName.trim() : ''
}

function readMcpElicitationUrl(request: UiServerRequest): string {
  const params = asRecord(request.params)
  return typeof params?.url === 'string' ? params.url.trim() : ''
}

function mcpElicitationAnswerKey(requestId: UiServerRequest['id'], fieldKey: string): string {
  return `${String(requestId)}:${fieldKey}`
}

function readMcpElicitationFields(request: UiServerRequest): McpElicitationField[] {
  const params = asRecord(request.params)
  const requestedSchema = asRecord(params?.requestedSchema)
  const properties = asRecord(requestedSchema?.properties)
  if (!properties) return []

  const required = new Set(
    Array.isArray(requestedSchema?.required)
      ? requestedSchema.required.filter((entry): entry is string => typeof entry === 'string')
      : [],
  )

  return Object.entries(properties)
    .map(([key, value]) => parseMcpElicitationField(key, asRecord(value), required.has(key)))
    .filter((field): field is McpElicitationField => field !== null)
}

function parseMcpElicitationField(
  key: string,
  schema: Record<string, unknown> | null,
  required: boolean,
): McpElicitationField | null {
  if (!schema) return null

  const label = typeof schema.title === 'string' && schema.title.trim().length > 0 ? schema.title.trim() : key
  const description = typeof schema.description === 'string' ? schema.description.trim() : ''
  const type = typeof schema.type === 'string' ? schema.type.trim() : ''

  if (type === 'boolean') {
    return { key, label, description, required, kind: 'boolean', inputType: 'checkbox', options: [], defaultValue: schema.default === true }
  }

  if (type === 'number' || type === 'integer') {
    return {
      key,
      label,
      description,
      required,
      kind: 'number',
      inputType: 'number',
      options: [],
      defaultValue: typeof schema.default === 'number' ? schema.default : '',
    }
  }

  const options = readMcpElicitationOptions(schema)
  if (type === 'array') {
    return {
      key,
      label,
      description,
      required,
      kind: 'multiEnum',
      inputType: 'checkbox',
      options,
      defaultValue: Array.isArray(schema.default)
        ? schema.default.filter((entry): entry is string => typeof entry === 'string')
        : [],
    }
  }

  if (options.length > 0) {
    return {
      key,
      label,
      description,
      required,
      kind: 'singleEnum',
      inputType: 'select',
      options,
      defaultValue: (typeof schema.default === 'string' ? schema.default : '') || options[0]?.value || '',
    }
  }

  return {
    key,
    label,
    description,
    required,
    kind: 'string',
    inputType: readMcpElicitationInputType(schema),
    options: [],
    defaultValue: typeof schema.default === 'string' ? schema.default : '',
  }
}

function readMcpElicitationOptions(schema: Record<string, unknown>): McpElicitationFieldOption[] {
  const titledSource = Array.isArray(schema.oneOf) ? schema.oneOf : Array.isArray(schema.anyOf) ? schema.anyOf : []
  const titledOptions = titledSource
    .map((option) => asRecord(option))
    .map((option) => ({
      value: typeof option?.const === 'string' ? option.const : '',
      label: typeof option?.title === 'string' && option.title.trim().length > 0 ? option.title : (typeof option?.const === 'string' ? option.const : ''),
    }))
    .filter((option) => option.value.length > 0)
  if (titledOptions.length > 0) return titledOptions

  const items = asRecord(schema.items)
  if (items) {
    const nestedOptions = readMcpElicitationOptions(items)
    if (nestedOptions.length > 0) return nestedOptions
  }

  const values = Array.isArray(schema.enum) ? schema.enum.filter((entry): entry is string => typeof entry === 'string') : []
  const names = Array.isArray(schema.enumNames) ? schema.enumNames.filter((entry): entry is string => typeof entry === 'string') : []
  return values.map((value, index) => ({ value, label: names[index] || value }))
}

function readMcpElicitationInputType(schema: Record<string, unknown>): string {
  const format = typeof schema.format === 'string' ? schema.format.trim() : ''
  if (format === 'email') return 'email'
  if (format === 'uri') return 'url'
  if (format === 'date') return 'date'
  if (format === 'date-time') return 'datetime-local'
  return 'text'
}

function readMcpElicitationFieldValue(requestId: UiServerRequest['id'], field: McpElicitationField): string | number | boolean | string[] {
  const saved = mcpElicitationAnswers.value[mcpElicitationAnswerKey(requestId, field.key)]
  return saved === undefined ? field.defaultValue : saved
}

function readMcpElicitationMultiValue(requestId: UiServerRequest['id'], field: McpElicitationField): string[] {
  const value = readMcpElicitationFieldValue(requestId, field)
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
}

function toolQuestionKey(requestId: UiServerRequest['id'], questionId: string): string {
  return `${String(requestId)}:${questionId}`
}

function readToolQuestions(request: UiServerRequest): ParsedToolQuestion[] {
  const params = asRecord(request.params)
  const questions = Array.isArray(params?.questions) ? params.questions : []
  const parsed: ParsedToolQuestion[] = []

  for (const row of questions) {
    const question = asRecord(row)
    if (!question) continue
    const id = typeof question.id === 'string' ? question.id : ''
    if (!id) continue

    const options = Array.isArray(question.options)
      ? question.options
        .map((option) => asRecord(option))
        .map((option) => ({
          label: typeof option?.label === 'string' ? option.label : '',
          description: typeof option?.description === 'string' ? option.description : '',
        }))
        .filter((option) => option.label.length > 0)
      : []

    parsed.push({
      id,
      header: typeof question.header === 'string' ? question.header : '',
      question: typeof question.question === 'string' ? question.question : '',
      isSecret: question.isSecret === true,
      isOther: question.isOther === true,
      options,
    })
  }

  return parsed
}

function readQuestionAnswer(requestId: UiServerRequest['id'], questionId: string, fallback: string): string {
  const key = toolQuestionKey(requestId, questionId)
  const saved = toolQuestionAnswers.value[key]
  if (typeof saved === 'string' && saved.length > 0) return saved
  return fallback
}

function onQuestionAnswerInput(requestId: UiServerRequest['id'], questionId: string, event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  const key = toolQuestionKey(requestId, questionId)
  toolQuestionAnswers.value = {
    ...toolQuestionAnswers.value,
    [key]: target.value,
  }
}

function readQuestionOptionDescription(requestId: UiServerRequest['id'], question: ParsedToolQuestion): string {
  const selected = readQuestionAnswer(requestId, question.id, question.options[0]?.label || '')
  const match = question.options.find((option) => option.label === selected)
  return match?.description ?? ''
}

function readQuestionOtherAnswer(requestId: UiServerRequest['id'], questionId: string): string {
  const key = toolQuestionKey(requestId, questionId)
  return toolQuestionOtherAnswers.value[key] ?? ''
}

function onQuestionAnswerChange(requestId: UiServerRequest['id'], questionId: string, value: string): void {
  const key = toolQuestionKey(requestId, questionId)
  toolQuestionAnswers.value = {
    ...toolQuestionAnswers.value,
    [key]: value,
  }
}

function onQuestionOtherAnswerInput(requestId: UiServerRequest['id'], questionId: string, event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  const key = toolQuestionKey(requestId, questionId)
  toolQuestionOtherAnswers.value = {
    ...toolQuestionOtherAnswers.value,
    [key]: target.value,
  }
}

function onMcpElicitationFieldInput(requestId: UiServerRequest['id'], field: McpElicitationField, event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  mcpElicitationAnswers.value = {
    ...mcpElicitationAnswers.value,
    [mcpElicitationAnswerKey(requestId, field.key)]: target.value,
  }
}

function onMcpElicitationBooleanToggle(requestId: UiServerRequest['id'], field: McpElicitationField, event: Event): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  mcpElicitationAnswers.value = {
    ...mcpElicitationAnswers.value,
    [mcpElicitationAnswerKey(requestId, field.key)]: target.checked,
  }
}

function onMcpElicitationMultiToggle(
  requestId: UiServerRequest['id'],
  field: McpElicitationField,
  optionValue: string,
  event: Event,
): void {
  const target = event.target
  if (!(target instanceof HTMLInputElement)) return
  const next = new Set(readMcpElicitationMultiValue(requestId, field))
  if (target.checked) next.add(optionValue)
  else next.delete(optionValue)
  mcpElicitationAnswers.value = {
    ...mcpElicitationAnswers.value,
    [mcpElicitationAnswerKey(requestId, field.key)]: Array.from(next),
  }
}

function onRespondApproval(requestId: UiServerRequest['id'], decision: 'accept' | 'acceptForSession' | 'decline' | 'cancel'): void {
  emit('respondServerRequest', {
    id: requestId,
    result: { decision },
  })
}

function onRespondPermissionsApproval(request: UiServerRequest, scope: 'turn' | 'session'): void {
  const params = asRecord(request.params)
  const permissions = asRecord(params?.permissions) ?? {}
  emit('respondServerRequest', {
    id: request.id,
    result: {
      permissions,
      scope,
    },
  })
}

function buildMcpElicitationContent(request: UiServerRequest): Record<string, unknown> {
  const content: Record<string, unknown> = {}
  for (const field of readMcpElicitationFields(request)) {
    const value = readMcpElicitationFieldValue(request.id, field)
    if (field.kind === 'multiEnum') {
      const arrayValue = Array.isArray(value) ? value : []
      if (arrayValue.length > 0 || field.required) content[field.key] = arrayValue
      continue
    }
    if (field.kind === 'boolean') {
      content[field.key] = Boolean(value)
      continue
    }
    if (field.kind === 'number') {
      const numberValue = typeof value === 'number' ? value : Number(String(value).trim())
      if (!Number.isNaN(numberValue)) content[field.key] = numberValue
      continue
    }
    const textValue = String(value ?? '').trim()
    if (textValue.length > 0 || field.required) content[field.key] = textValue
  }
  return content
}

function onRespondMcpElicitation(request: UiServerRequest, action: 'accept' | 'decline' | 'cancel'): void {
  const params = asRecord(request.params)
  const result: Record<string, unknown> = { action }
  if (action === 'accept' && typeof params?.mode === 'string' && params.mode === 'form') {
    result.content = buildMcpElicitationContent(request)
  }
  emit('respondServerRequest', {
    id: request.id,
    result,
  })
}

function onRespondToolRequestUserInput(request: UiServerRequest): void {
  const questions = readToolQuestions(request)
  const answers: Record<string, { answers: string[] }> = {}

  for (const question of questions) {
    const selected = readQuestionAnswer(request.id, question.id, question.options[0]?.label || '')
    const other = readQuestionOtherAnswer(request.id, question.id).trim()
    const values = [selected, other].map((value) => value.trim()).filter((value) => value.length > 0)
    answers[question.id] = { answers: values }
  }

  emit('respondServerRequest', {
    id: request.id,
    result: { answers },
  })
}

function onRespondToolCallFailure(requestId: UiServerRequest['id']): void {
  emit('respondServerRequest', {
    id: requestId,
    result: {
      success: false,
      contentItems: [
        {
          type: 'inputText',
          text: 'Tool call rejected from Linux-Codex-Webui UI.',
        },
      ],
    },
  })
}

function onRespondToolCallSuccess(requestId: UiServerRequest['id']): void {
  emit('respondServerRequest', {
    id: requestId,
    result: {
      success: true,
      contentItems: [],
    },
  })
}

function onRespondEmptyResult(requestId: UiServerRequest['id']): void {
  emit('respondServerRequest', {
    id: requestId,
    result: {},
  })
}

function onRejectUnknownRequest(requestId: UiServerRequest['id']): void {
  emit('respondServerRequest', {
    id: requestId,
    error: {
      code: -32000,
      message: 'Rejected from Linux-Codex-Webui UI.',
    },
  })
}

function scrollToBottom(): void {
  const container = conversationListRef.value
  const anchor = bottomAnchorRef.value
  if (!container || !anchor) return
  container.scrollTop = container.scrollHeight
  anchor.scrollIntoView({ block: 'end' })
}

function isAtBottom(container: HTMLElement): boolean {
  const distance = container.scrollHeight - (container.scrollTop + container.clientHeight)
  return distance <= BOTTOM_THRESHOLD_PX
}

let lastUserScrollIntentAt = 0

function onConversationUserScrollIntent(): void {
  lastUserScrollIntentAt = Date.now()
}

function hasRecentUserScrollIntent(): boolean {
  return Date.now() - lastUserScrollIntentAt <= USER_SCROLL_INTENT_WINDOW_MS
}

function applyConversationScrollState(): void {
  const container = conversationListRef.value
  if (!container) return

  if (autoFollowOutput.value) {
    enforceBottomState()
    return
  }
}

function enforceBottomState(): void {
  const container = conversationListRef.value
  if (!container) return
  scrollToBottom()
}

function shouldLockToBottom(): boolean {
  return autoFollowOutput.value
}

function runBottomLockFrame(): void {
  if (!shouldLockToBottom()) {
    bottomLockFramesLeft = 0
    bottomLockFrame = 0
    return
  }

  enforceBottomState()
  bottomLockFramesLeft -= 1
  if (bottomLockFramesLeft <= 0) {
    bottomLockFrame = 0
    return
  }
  bottomLockFrame = requestAnimationFrame(runBottomLockFrame)
}

function scheduleBottomLock(frames = 6): void {
  if (!shouldLockToBottom()) return
  if (bottomLockFrame) {
    cancelAnimationFrame(bottomLockFrame)
    bottomLockFrame = 0
  }
  bottomLockFramesLeft = Math.max(frames, 1)
  bottomLockFrame = requestAnimationFrame(runBottomLockFrame)
}

function onPendingImageSettled(): void {
  scheduleBottomLock(3)
}

function jumpToLatest(): void {
  autoFollowOutput.value = true
  enforceBottomState()
  scheduleBottomLock(4)
}

async function loadMoreAbove(): Promise<void> {
  const container = conversationListRef.value
  if (!container || !hasMoreAbove.value || isLoadingMore.value || props.isLoadingPersistedAbove === true) return

  isLoadingMore.value = true
  const threadIdAtStart = props.activeThreadId

  const prevScrollHeight = container.scrollHeight
  const prevScrollTop = container.scrollTop

  try {
    if (props.hasMorePersistedAbove === true) {
      await props.loadEarlierMessages?.(threadIdAtStart)
    }

    await nextTick()

    // Discard scroll restoration if the thread changed while we were awaiting.
    if (props.activeThreadId === threadIdAtStart) {
      container.scrollTop = prevScrollTop + (container.scrollHeight - prevScrollHeight)
    }
  } finally {
    isLoadingMore.value = false
  }
}

defineExpose({
  jumpToLatest,
})

function bindPendingImageHandlers(): void {
  if (!shouldLockToBottom()) return
  const container = conversationListRef.value
  if (!container) return

  const images = container.querySelectorAll<HTMLImageElement>('img.message-image-preview')
  for (const image of images) {
    if (image.complete || trackedPendingImages.has(image)) continue
    trackedPendingImages.add(image)
    image.addEventListener('load', onPendingImageSettled, { once: true })
    image.addEventListener('error', onPendingImageSettled, { once: true })
  }
}

async function scheduleConversationScroll(): Promise<void> {
  if (conversationScrollPromise) return conversationScrollPromise

  conversationScrollPromise = nextTick().then(() => new Promise<void>((resolve) => {
    if (conversationScrollFrame) {
      cancelAnimationFrame(conversationScrollFrame)
    }
    conversationScrollFrame = requestAnimationFrame(() => {
      conversationScrollFrame = 0
      conversationScrollPromise = null
      applyConversationScrollState()
      bindPendingImageHandlers()
      scheduleBottomLock()
      resolve()
    })
  }))

  return conversationScrollPromise
}

function clearRenderCaches(): void {
  messageBlockCache.clear()
  inlineSegmentCache.clear()
  markdownHtmlCache.clear()
  highlightHtmlCache.clear()
}

watch(
  () => props.messages,
  async (next) => {
    if (props.isLoading) return

    const commandIds = new Set(
      next
        .filter((message) => message.messageType === 'commandExecution' && message.commandExecution)
        .map(messageIdentityKey),
    )
    expandedCommandIds.value = pruneCommandIdSet(expandedCommandIds.value, commandIds)
    collapsedAutoCommandIds.value = pruneCommandIdSet(collapsedAutoCommandIds.value, commandIds)
    expandedCommandGroupIds.value = pruneCommandIdSet(
      expandedCommandGroupIds.value,
      new Set(Object.keys(groupedCommandsByLatestIdentity.value)),
    )
    expandedFileChangeSummaryIds.value = pruneCommandIdSet(
      expandedFileChangeSummaryIds.value,
      new Set([
        ...Object.keys(anchoredFileChangeSummaryByAnchorIdentity.value),
        ...Object.keys(standaloneFileChangeSummaryByMessageIdentity.value),
      ]),
    )
    expandedRequestUserInputSummaryIds.value = pruneCommandIdSet(
      expandedRequestUserInputSummaryIds.value,
      new Set(next.filter(isRequestUserInputSummaryMessage).map(messageIdentityKey)),
    )

    await scheduleConversationScroll()
  },
)

watch(
  () => props.messages.some((message) => message.text.includes('```')),
  (hasCodeBlocks) => {
    if (!hasCodeBlocks || highlightJsModule.value) return
    void ensureHighlightJsLoaded()
  },
  { immediate: true },
)

watch(
  activeCommandMessageIdentity,
  (nextId, prevId) => {
    if (!prevId || prevId === nextId) return
    if (!collapsedAutoCommandIds.value.has(prevId)) return
    const nextCollapsedAuto = new Set(collapsedAutoCommandIds.value)
    nextCollapsedAuto.delete(prevId)
    collapsedAutoCommandIds.value = nextCollapsedAuto
  },
)

watch(
  () => props.pendingRequests,
  async () => {
    if (props.isLoading) return
    await scheduleConversationScroll()
  },
  { deep: true },
)

watch(
  () => props.liveOverlay,
  async (overlay) => {
    if (!overlay) return
    if (!autoFollowOutput.value) return
    await nextTick()
    enforceBottomState()
    scheduleBottomLock(8)
  },
  { deep: true },
)

watch(
  () => props.isLoading,
  async (loading) => {
    if (loading) return
    await scheduleConversationScroll()
  },
)

watch(
  () => props.activeThreadId,
  async () => {
    commandOutputCache.clear()
    commandOutputRenderVersion.value += 1
    autoFollowOutput.value = true
    modalImageUrl.value = ''
    isLoadingMore.value = false
    fileChangeActionState.value = {}
    fileChangeActionError.value = {}
    fileChangeRedoPatchIds.value = {}
    await scheduleConversationScroll()
  },
  { flush: 'post' },
)

function onConversationScroll(): void {
  const container = conversationListRef.value
  if (!container || props.isLoading) return
  const atBottom = isAtBottom(container)
  const userScrollIntent = hasRecentUserScrollIntent()

  if (atBottom) {
    autoFollowOutput.value = true
  } else if (!autoFollowOutput.value || userScrollIntent) {
    autoFollowOutput.value = false
  } else {
    scheduleBottomLock(2)
  }

  if (userScrollIntent && hasMoreAbove.value && !isLoadingMore.value && container.scrollTop < LOAD_MORE_SCROLL_THRESHOLD_PX) {
    void loadMoreAbove()
  }
}

const failedMarkdownImages = ref(new Set<string>())

function markdownImageKey(message: UiMessage, blockIndex: number): string {
  return `${messageIdentityKey(message)}:${blockIndex}`
}

function isMarkdownImageFailed(message: UiMessage, blockIndex: number): boolean {
  return failedMarkdownImages.value.has(markdownImageKey(message, blockIndex))
}

function onMarkdownImageError(message: UiMessage, blockIndex: number): void {
  const next = new Set(failedMarkdownImages.value)
  next.add(markdownImageKey(message, blockIndex))
  failedMarkdownImages.value = next
  markdownImageFailureVersion.value += 1
}

function openImageModal(imageUrl: string): void {
  const normalized = imageUrl.trim()
  if (!normalized) return
  modalImageUrl.value = normalized
}

function closeImageModal(): void {
  modalImageUrl.value = ''
}

function onConversationClick(event: MouseEvent): void {
  const target = event.target
  if (!(target instanceof Element)) return
  const container = conversationListRef.value
  if (!container) return

  const wrapButton = target.closest('button[data-message-code-wrap]') as HTMLButtonElement | null
  if (wrapButton && container.contains(wrapButton)) {
    const block = wrapButton.closest('.message-code-block')
    if (!block) return
    event.preventDefault()
    const wrapped = block.classList.toggle('is-wrapped')
    wrapButton.setAttribute('aria-pressed', String(wrapped))
    const label = (wrapped ? wrapButton.dataset.unwrapLabel : wrapButton.dataset.wrapLabel) ?? t('Wrap lines')
    wrapButton.setAttribute('aria-label', label)
    wrapButton.setAttribute('title', label)
    return
  }

  const copyButton = target.closest('button[data-message-code-copy]') as HTMLButtonElement | null
  if (copyButton && container.contains(copyButton)) {
    const code = copyButton.closest('.message-code-block')?.querySelector('code')
    if (!code) return
    event.preventDefault()
    event.stopPropagation()
    void copyCodeBlock(code.textContent ?? '', copyButton)
    return
  }

  const image = target.closest('img.message-image-preview') as HTMLImageElement | null
  const button = target.closest('button.message-image-button') as HTMLButtonElement | null
  const source = image?.currentSrc || image?.getAttribute('src') || button?.dataset.imageSrc || ''
  if (!source) return
  if (image && !container.contains(image)) return
  if (!image && button && !container.contains(button)) return

  event.preventDefault()
  event.stopPropagation()
  openImageModal(source)
}

onMounted(() => {
  window.addEventListener('pointerdown', onWindowPointerDownForFileLinkContextMenu)
  window.addEventListener('blur', onWindowBlurForFileLinkContextMenu)
  window.addEventListener('keydown', onWindowKeydownForFileLinkContextMenu)
})

onBeforeUnmount(() => {
  clearRenderCaches()
  if (conversationScrollFrame) {
    cancelAnimationFrame(conversationScrollFrame)
    conversationScrollFrame = 0
  }
  if (bottomLockFrame) {
    cancelAnimationFrame(bottomLockFrame)
    bottomLockFrame = 0
  }
  if (copiedMessageResetTimer) {
    clearTimeout(copiedMessageResetTimer)
    copiedMessageResetTimer = null
  }
  if (copiedCodeBlockResetTimer) {
    clearTimeout(copiedCodeBlockResetTimer)
    copiedCodeBlockResetTimer = null
  }
  window.removeEventListener('pointerdown', onWindowPointerDownForFileLinkContextMenu)
  window.removeEventListener('blur', onWindowBlurForFileLinkContextMenu)
  window.removeEventListener('keydown', onWindowKeydownForFileLinkContextMenu)
})
</script>

<style scoped>
@reference "tailwindcss";

.conversation-root {
  @apply relative h-full min-h-0 min-w-0 p-0 flex flex-col overflow-y-hidden overflow-x-hidden bg-transparent border-none rounded-none;
}

.conversation-loading {
  @apply m-0 px-6 text-sm text-slate-500;
}

.conversation-empty {
  @apply m-0 px-6 text-sm text-slate-500;
}

.conversation-list {
  @apply h-full min-h-0 list-none m-0 px-2 sm:px-6 py-0 overflow-y-auto overflow-x-visible flex flex-col gap-2 sm:gap-3;
}

.conversation-item {
  @apply my-0 mx-auto w-full min-w-0 flex;
  max-width: min(var(--chat-column-max, 72rem), 100%);
}

.conversation-item-request {
  @apply justify-center;
}

.conversation-item-overlay {
  @apply justify-center;
}

.message-row {
  @apply relative w-full min-w-0 max-w-[min(var(--chat-column-max,45rem),100%)] mx-auto flex;
}

.message-row[data-role='user'] {
  @apply justify-end;
}

.message-row[data-role='assistant'],
.message-row[data-role='system'] {
  @apply justify-start;
}

.conversation-bottom-anchor {
  @apply h-px;
}

.jump-to-latest-button {
  @apply absolute left-1/2 bottom-4 z-20 inline-flex h-11 w-11 -translate-x-1/2 items-center justify-center rounded-full border border-slate-300 bg-white/96 text-slate-700 shadow-lg shadow-slate-900/10 transition-colors hover:bg-white hover:text-slate-900;
}

.jump-to-latest-icon {
  transform: rotate(180deg);
}

.message-stack {
  @apply flex flex-col w-full min-w-0;
}

.request-card {
  @apply w-full max-w-[min(var(--chat-column-max,45rem),100%)] rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 flex flex-col gap-2;
}

.request-title {
  @apply m-0 text-sm leading-5 font-semibold text-amber-900;
}

.request-meta {
  @apply m-0 text-xs leading-4 text-amber-700;
}

.request-reason {
  @apply m-0 text-sm leading-5 text-amber-900 whitespace-pre-wrap break-words;
  overflow-wrap: anywhere;
}

.request-actions {
  @apply flex flex-wrap gap-2;
}

.request-button {
  @apply rounded-md border border-amber-300 bg-white px-3 py-1.5 text-xs text-amber-900 hover:bg-amber-100 transition;
}

.request-button-primary {
  @apply border-amber-500 bg-amber-500 text-white hover:bg-amber-600;
}

.request-user-input {
  @apply flex flex-col gap-3;
}

.request-question {
  @apply flex flex-col gap-1;
}

.request-question-title {
  @apply m-0 text-sm leading-5 font-medium text-amber-900;
}

.request-question-text {
  @apply m-0 text-xs leading-4 text-amber-800;
}

.request-question-option-description {
  @apply m-0 text-xs leading-4 text-amber-700;
}

.request-link {
  @apply inline-flex w-fit rounded-md border border-amber-300 bg-white px-3 py-1.5 text-xs text-amber-900 hover:bg-amber-100 transition;
}

.request-select {
  @apply h-8 rounded-md border border-amber-300 bg-white px-2 text-sm text-amber-900;
}

.request-input {
  @apply h-8 rounded-md border border-amber-300 bg-white px-2 text-sm text-amber-900 placeholder:text-amber-500;
}

.request-checkbox-list {
  @apply flex flex-col gap-1.5;
}

.request-checkbox-row {
  @apply flex items-center gap-2 text-sm text-amber-900;
}

.live-overlay-inline {
  @apply w-full max-w-[min(var(--chat-column-max,45rem),100%)] px-0 py-1 flex flex-col gap-1;
}

.live-overlay-label {
  @apply m-0 text-sm leading-5 font-medium text-zinc-600;
}

.live-overlay-reasoning {
  @apply m-0 text-sm leading-5 text-zinc-500 whitespace-pre-wrap break-words;
  display: block;
  max-height: calc(1.25rem * 5);
  overflow: auto;
  overflow-wrap: anywhere;
  scrollbar-width: none;
  mask-image: linear-gradient(to top, black 75%, transparent 100%);
  -webkit-mask-image: linear-gradient(to top, black 75%, transparent 100%);
}

.live-overlay-reasoning::-webkit-scrollbar {
  display: none;
}

.live-overlay-error {
  @apply m-0 flex items-start justify-between gap-3 text-sm leading-5 text-rose-600 whitespace-pre-wrap;
}

.live-overlay-feedback {
  @apply shrink-0 rounded-full border border-rose-200 bg-white px-2.5 py-1 text-xs font-semibold leading-none text-rose-700 transition hover:bg-rose-100 focus:outline-none focus:ring-2 focus:ring-rose-300;
}

.turn-error-feedback {
  @apply mt-3 inline-flex w-fit rounded-full border border-rose-200 bg-white px-2.5 py-1 text-xs font-semibold leading-none text-rose-700 transition hover:bg-rose-100 focus:outline-none focus:ring-2 focus:ring-rose-300;
}

.message-body {
  @apply flex flex-col min-w-0 max-w-full;
  width: fit-content;
}

.message-body[data-role='user'] {
  @apply ml-auto items-end;
  align-self: flex-end;
}

.message-timestamp {
  @apply mt-1 px-1 text-[11px] leading-4 text-slate-400;
}

.message-toolbar {
  @apply mt-1 self-start flex items-center gap-1 opacity-30;
  transition: opacity 120ms var(--ui-ease-out);
}

.message-row:focus-within .message-toolbar {
  @apply opacity-100;
}

.message-copy-button {
  @apply inline-flex min-h-7 items-center gap-1 rounded-full border border-slate-200 bg-white/90 px-2 py-1 text-[11px] font-medium leading-none text-slate-500 transition-colors hover:border-slate-300 hover:bg-white hover:text-slate-900;
}

.message-fork-button {
  @apply inline-flex min-h-7 items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium leading-none text-slate-500 transition-colors hover:text-slate-900;
}


.message-copy-button[data-copied='true'] {
  @apply border-emerald-200 bg-emerald-50 text-emerald-700;
}

.message-edit-button {
  @apply inline-flex min-h-7 items-center gap-1 rounded-full px-2 py-1 text-[11px] font-medium leading-none text-amber-600/70 transition-colors hover:text-amber-700;
}

.message-fork-icon,
.message-copy-icon,
.message-edit-icon {
  @apply text-[10px];
}

.message-fork-label,
.message-copy-label,
.message-edit-label {
  @apply leading-none;
}

@media (pointer: coarse) {
  .message-toolbar {
    @apply opacity-100;
  }

  .message-copy-button,
  .message-fork-button,
  .message-edit-button {
    @apply min-h-11 min-w-11 justify-center px-2 py-1.5 text-xs;
  }
}

@media (hover: hover) and (pointer: fine) {
  .message-row:hover .message-toolbar {
    @apply opacity-100;
  }
}

.message-image-list {
  @apply list-none m-0 mb-2 p-0 flex flex-wrap gap-2;
}

.message-image-list[data-role='user'] {
  @apply ml-auto justify-end;
}

.message-generated-image-list {
  @apply gap-3;
}

.message-image-item {
  @apply m-0;
}

.message-image-button {
  @apply block rounded-xl overflow-hidden border border-slate-300 bg-white p-0 transition hover:border-slate-400;
  cursor: zoom-in;
}

.message-image-preview {
  @apply block w-16 h-16 object-cover;
  cursor: zoom-in;
}

.message-generated-image-preview {
  @apply w-auto h-auto max-w-[min(560px,85vw)] max-h-[min(460px,62vh)] object-contain bg-white;
}

.message-file-attachments {
  @apply mb-2 flex flex-wrap gap-1.5;
}

.message-skill-attachments {
  @apply mb-2 flex flex-wrap justify-end gap-1.5;
}

.message-chat-attachments {
  @apply mb-2 flex flex-wrap justify-end gap-1.5;
}

.message-chat-chip {
  @apply inline-flex max-w-full items-center gap-1.5 rounded-md border border-sky-200 bg-sky-50 px-2 py-0.5 text-xs text-sky-800 no-underline hover:bg-sky-100;
}

.message-chat-chip-prefix {
  @apply h-3.5 w-3.5 shrink-0;
}

.message-chat-chip-name {
  @apply min-w-0 max-w-48 truncate;
}

.message-file-chip {
  @apply inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-zinc-50 px-2 py-0.5 text-xs text-zinc-700;
}

.message-skill-chip {
  @apply inline-flex max-w-full items-center gap-1.5 rounded-md border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs text-emerald-800 no-underline transition hover:border-emerald-300 hover:bg-emerald-100 hover:text-emerald-900;
}

.message-skill-chip-prefix {
  @apply shrink-0 font-medium text-emerald-700;
}

.message-skill-chip-name {
  @apply min-w-0 max-w-48 truncate font-mono;
}

.message-file-chip-icon {
  @apply text-[10px] leading-none;
}

.message-file-chip-name {
  @apply truncate max-w-48 font-mono;
}

.message-card {
  @apply max-w-[min(var(--chat-card-max,76ch),100%)] px-0 py-0 bg-transparent border-none rounded-none;
}

.message-text-flow {
  @apply flex flex-col gap-2;
}

.request-user-input-summary {
  @apply flex max-w-[min(var(--chat-card-max,76ch),100%)] flex-col overflow-hidden rounded-xl border border-indigo-200 bg-indigo-50/80 text-slate-900;
}

.request-user-input-summary[data-status='unanswered'] {
  @apply border-amber-200 bg-amber-50/80;
}

.request-user-input-summary-header {
  @apply flex min-h-10 w-full cursor-pointer items-center gap-2 border-0 bg-transparent px-3 py-2 text-left;
}

.request-user-input-summary-header:focus-visible {
  @apply outline-none ring-2 ring-inset ring-indigo-400;
}

.request-user-input-summary-title {
  @apply shrink-0 text-sm font-semibold text-indigo-950;
}

.request-user-input-summary-count {
  @apply min-w-0 flex-1 truncate text-xs text-slate-500;
}

.request-user-input-summary-badge {
  @apply inline-flex shrink-0 items-center rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800;
}

.request-user-input-summary-badge[data-status='unanswered'] {
  @apply bg-amber-100 text-amber-900;
}

.request-user-input-summary-chevron {
  @apply inline-flex shrink-0 text-[10px] text-slate-500 transition-transform;
}

.request-user-input-summary-chevron[data-expanded='true'] {
  transform: rotate(90deg);
}

.request-user-input-summary-body {
  @apply flex flex-col gap-2 border-t border-indigo-200/80 px-3 py-3;
}

.request-user-input-summary[data-status='unanswered'] .request-user-input-summary-body {
  @apply border-amber-200/80;
}

.request-user-input-summary-question {
  @apply rounded-lg border border-white/80 bg-white/70 px-3 py-2;
}

.request-user-input-summary-question-title {
  @apply m-0 text-sm font-medium leading-5 text-slate-900;
}

.request-user-input-summary-question-text {
  @apply mt-1 whitespace-pre-wrap break-words text-xs leading-5 text-slate-600;
}

.request-user-input-summary-answer {
  @apply mt-2 flex flex-wrap items-baseline gap-x-2 gap-y-1 whitespace-pre-wrap break-words text-sm leading-5 text-slate-800;
}

.request-user-input-summary-answer-label {
  @apply shrink-0 text-[11px] font-semibold uppercase tracking-wide text-indigo-600;
}

.plan-card {
  @apply flex max-w-[min(var(--chat-card-max,76ch),100%)] flex-col gap-3 rounded-2xl border border-sky-200 bg-sky-50 px-4 py-3 text-slate-900;
}

.plan-card[data-collapsed='true'] {
  @apply gap-0 py-2.5;
}

.plan-card-header {
  @apply flex w-full cursor-pointer items-center gap-3 border-0 bg-transparent p-0 text-left;
}

.plan-card-header:focus-visible {
  @apply rounded-lg outline-none ring-2 ring-sky-400 ring-offset-2 ring-offset-sky-50;
}

.plan-card-title {
  @apply m-0 shrink-0 text-sm font-semibold leading-5 text-sky-900;
}

.plan-card-summary {
  @apply min-w-0 flex-1 truncate text-xs text-slate-600;
}

.plan-card-header-actions {
  @apply ml-auto inline-flex shrink-0 items-center gap-2;
}

.plan-card-badge {
  @apply inline-flex items-center rounded-full bg-sky-200 px-2 py-0.5 text-[11px] font-medium leading-4 text-sky-900;
}

.plan-card-badge[data-lifecycle='completed'] {
  @apply bg-emerald-200 text-emerald-900;
}

.plan-card-badge[data-lifecycle='failed'] {
  @apply bg-rose-200 text-rose-900;
}

.plan-card-badge[data-lifecycle='interrupted'],
.plan-card-badge[data-lifecycle='incomplete'] {
  @apply bg-amber-200 text-amber-900;
}

.plan-card-chevron {
  @apply inline-flex text-[10px] text-slate-500 transition-transform;
}

.plan-card-chevron[data-expanded='true'] {
  transform: rotate(90deg);
}

.plan-card-explanation {
  @apply text-slate-700;
}

.plan-card-markdown {
  @apply flex flex-col gap-2;
}

.plan-card-markdown :deep(.message-text),
.plan-card-markdown :deep(.message-heading),
.plan-card-markdown :deep(.message-blockquote),
.plan-card-markdown :deep(.message-list),
.plan-card-markdown :deep(.message-table-wrap),
.plan-card-markdown :deep(.message-code-block),
.plan-card-markdown :deep(.message-divider) {
  @apply m-0;
}

.plan-card-markdown :deep(.message-text) {
  @apply text-sm leading-relaxed whitespace-pre-wrap text-slate-800;
}

.plan-card-markdown :deep(.message-heading) {
  @apply text-slate-900 tracking-tight;
}

.plan-card-markdown :deep(.message-heading-h1) {
  @apply text-2xl font-semibold leading-tight;
}

.plan-card-markdown :deep(.message-heading-h2) {
  @apply text-xl font-semibold leading-tight;
}

.plan-card-markdown :deep(.message-heading-h3) {
  @apply text-lg font-semibold leading-snug;
}

.plan-card-markdown :deep(.message-heading-h4) {
  @apply text-base font-semibold leading-snug;
}

.plan-card-markdown :deep(.message-heading-h5) {
  @apply text-sm font-semibold leading-snug uppercase tracking-[0.02em];
}

.plan-card-markdown :deep(.message-heading-h6) {
  @apply text-xs font-semibold leading-snug uppercase tracking-[0.04em] text-slate-600;
}

.plan-card-markdown :deep(.message-blockquote) {
  @apply border-l-4 border-slate-300 pl-4 py-1 text-sm leading-relaxed whitespace-pre-wrap text-slate-700 bg-slate-50/70 rounded-r-lg;
}

.plan-card-markdown :deep(.message-list) {
  @apply pl-5 text-sm leading-relaxed text-slate-800 flex flex-col gap-1.5;
}

.plan-card-markdown :deep(.message-list-unordered) {
  @apply list-disc;
}

.plan-card-markdown :deep(.message-list-ordered) {
  @apply list-decimal;
}

.plan-card-markdown :deep(.message-list-item) {
  @apply pl-1;
}

.plan-card-markdown :deep(.message-list-item-text) {
  @apply whitespace-pre-wrap;
}

.plan-card-markdown :deep(.message-list-item-paragraph + .message-list-item-paragraph) {
  @apply mt-2;
}

.plan-card-markdown :deep(.message-task-list) {
  @apply list-none pl-0;
}

.plan-card-markdown :deep(.message-task-item) {
  @apply flex items-start gap-2;
}

.plan-card-markdown :deep(.message-task-checkbox) {
  @apply mt-0.5 text-sm leading-none text-slate-500 select-none;
}

.plan-card-markdown :deep(.message-image-button-html) {
  @apply block rounded-xl overflow-hidden border border-slate-300 bg-white p-0 transition hover:border-slate-400;
  cursor: zoom-in;
}

.plan-card-markdown :deep(.message-image-preview) {
  @apply block w-auto h-auto max-w-[min(560px,85vw)] max-h-[min(460px,62vh)] object-contain bg-white;
  cursor: zoom-in;
}

.plan-card-markdown :deep(.message-table) {
  @apply bg-white/90;
}

.plan-step-list {
  @apply m-0 flex list-none flex-col gap-2 p-0;
}

.plan-step-item {
  @apply flex items-start gap-2 rounded-xl border border-white/70 bg-white/80 px-3 py-2 text-sm leading-relaxed text-slate-800;
}

.plan-step-item[data-status='completed'] {
  @apply border-emerald-200 bg-emerald-50/80;
}

.plan-step-item[data-status='inProgress'] {
  @apply border-amber-200 bg-amber-50/80;
}

.plan-step-status {
  @apply mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-200 text-xs font-semibold text-slate-700;
}

.plan-step-status[data-status='completed'] {
  @apply bg-emerald-200 text-emerald-900;
}

.plan-step-status[data-status='inProgress'] {
  @apply bg-amber-200 text-amber-900;
}

.plan-step-text {
  @apply min-w-0 flex-1;
}

.plan-card-actions {
  @apply mt-3 flex justify-end;
}

.plan-card-implement-button {
  @apply inline-flex items-center rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-800 transition hover:border-slate-400 hover:bg-slate-50;
}

.message-text {
  @apply m-0 text-sm leading-relaxed whitespace-pre-wrap break-words text-slate-800;
  overflow-wrap: anywhere;
}

.message-heading {
  @apply m-0 text-slate-900 tracking-tight;
}

.message-heading-h1 {
  @apply text-2xl font-semibold leading-tight;
}

.message-heading-h2 {
  @apply text-xl font-semibold leading-tight;
}

.message-heading-h3 {
  @apply text-lg font-semibold leading-snug;
}

.message-heading-h4 {
  @apply text-base font-semibold leading-snug;
}

.message-heading-h5 {
  @apply text-sm font-semibold leading-snug uppercase tracking-[0.02em];
}

.message-heading-h6 {
  @apply text-xs font-semibold leading-snug uppercase tracking-[0.04em] text-slate-600;
}

.message-blockquote {
  @apply m-0 border-l-4 border-slate-300 pl-4 py-1 text-sm leading-relaxed whitespace-pre-wrap break-words text-slate-700 bg-slate-50/70 rounded-r-lg;
  overflow-wrap: anywhere;
}

.message-list {
  @apply m-0 pl-5 text-sm leading-relaxed text-slate-800 flex flex-col gap-1.5;
}

.message-list-unordered {
  @apply list-disc;
}

.message-list-ordered {
  @apply list-decimal;
}

.message-list-item {
  @apply pl-1;
}

.message-list-item-content {
  @apply flex flex-col gap-1.5;
}

.message-list-item-text {
  @apply whitespace-pre-wrap break-words;
  overflow-wrap: anywhere;
}

.message-list-item-paragraph + .message-list-item-paragraph {
  @apply mt-2;
}

.message-task-list {
  @apply list-none pl-0;
}

.message-task-item {
  @apply flex items-start gap-2;
}

.message-task-checkbox {
  @apply mt-0.5 text-sm leading-none text-slate-500 select-none;
}

.message-table-wrap {
  @apply w-full overflow-x-auto;
}

.message-table {
  @apply min-w-full border-separate border-spacing-0 overflow-hidden rounded-xl border border-slate-200 bg-white text-sm text-slate-800;
}

.message-table-head-cell,
.message-table-cell {
  @apply border-b border-l border-slate-200 px-3 py-2 align-top whitespace-pre-wrap break-words;
  overflow-wrap: anywhere;
}

.message-table-head-cell:first-child,
.message-table-cell:first-child {
  @apply border-l-0;
}

.message-table-head-cell {
  @apply bg-slate-100 font-semibold text-slate-900;
}

.message-table-body-row:last-child .message-table-cell {
  @apply border-b-0;
}

.message-bold-text {
  @apply font-semibold text-slate-900;
}

.message-italic-text {
  @apply italic;
}

.message-strikethrough-text {
  @apply line-through text-slate-500;
}

.message-markdown-image {
  @apply w-auto h-auto max-w-[min(560px,85vw)] max-h-[min(460px,62vh)] object-contain bg-white;
}

.file-link-context-menu {
  @apply fixed min-w-36 border p-1;
  z-index: var(--ui-z-popover);
  border-radius: var(--ui-radius-card);
  border-color: var(--mac-border-strong);
  background: var(--mac-solid);
  box-shadow: var(--mac-shadow-menu);
}

.file-link-context-menu-item {
  @apply block w-full rounded-md px-2 py-1.5 text-left text-xs text-zinc-700 hover:bg-zinc-100;
}

.message-divider {
  @apply m-0 border-0 h-px bg-slate-300/80;
}

.message-stack[data-role='user'] {
  @apply items-end;
}

.message-stack[data-role='assistant'],
.message-stack[data-role='system'] {
  @apply items-start;
}

.message-card[data-role='user'] {
  @apply max-w-[min(560px,100%)] border px-4 py-3;
  border-radius: 18px 18px 6px 18px;
  border-color: var(--mac-border);
  background: color-mix(in srgb, var(--mac-surface-strong) 88%, var(--mac-accent) 12%);
  box-shadow: 0 8px 24px rgb(35 54 78 / 8%), inset 0 1px 0 var(--mac-highlight);
  width: fit-content;
  margin-left: auto;
  align-self: flex-end;
}

.automation-message-label {
  @apply mb-2 flex flex-wrap items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.12em] text-slate-500;
}

.automation-message-label code {
  @apply rounded-full bg-white/70 px-2 py-0.5 text-[10px] normal-case tracking-normal text-slate-600;
}

.message-card[data-role='assistant'],
.message-card[data-role='system'] {
  @apply px-0 py-0 bg-transparent border-none rounded-none;
}

:global(.dark) .message-file-chip {
  @apply border-zinc-700 bg-zinc-900 text-zinc-200;
}

:global(.dark) .message-skill-chip {
  @apply border-emerald-800/70 bg-emerald-950/50 text-emerald-100;
}

:global(.dark) .message-skill-chip-prefix {
  @apply text-emerald-300;
}

.conversation-item[data-message-type='worked'] .message-stack,
.conversation-item[data-message-type='worked'] .message-body,
.conversation-item[data-message-type='worked'] .message-card {
  @apply w-full max-w-full;
}

.worked-separator-wrap {
  @apply w-full flex flex-col gap-0;
}

.worked-separator {
  @apply w-full flex items-center gap-3 bg-transparent border-none cursor-pointer p-0;
}

.worked-chevron {
  @apply text-[9px] text-zinc-400 transition-transform duration-200 flex-shrink-0;
}

.worked-chevron-open {
  transform: rotate(90deg);
}

.worked-separator-line {
  @apply h-px bg-zinc-300/80 flex-1;
}

.worked-separator-text {
  @apply m-0 text-sm leading-relaxed font-normal text-slate-800;
}

.worked-details {
  @apply flex flex-col gap-1.5 pt-2;
}

.worked-cmd-item {
  @apply flex flex-col;
}

.image-modal-backdrop {
  @apply fixed inset-0 bg-black/40 p-6 flex items-center justify-center;
  z-index: var(--ui-z-preview);
  cursor: zoom-out;
}

.image-modal-content {
  @apply relative z-10 max-w-[min(92vw,1100px)] max-h-[92vh];
  cursor: default;
}

.image-modal-close {
  @apply absolute top-2 right-2 z-10 w-10 h-10 rounded-full bg-white/90 text-slate-900 border border-slate-300 flex items-center justify-center;
}

.image-modal-image {
  @apply block max-w-full max-h-[90vh] rounded-2xl shadow-2xl bg-white;
}

.icon-svg {
  @apply w-5 h-5;
}

.cmd-row {
  @apply w-full flex items-center gap-2 px-3 py-1.5 rounded-lg border border-zinc-200 bg-zinc-50 cursor-pointer transition-colors text-left hover:bg-zinc-100;
}

.cmd-row.cmd-row-group {
  @apply border-dashed border-zinc-300 bg-zinc-100/90 text-zinc-600;
}

.cmd-row.cmd-compact {
  gap: 0.375rem;
  padding: 0.375rem 0.625rem;
  border-radius: 0.625rem;
}

.cmd-row.cmd-compact .cmd-chevron {
  font-size: 9px;
}

.cmd-row.cmd-compact .cmd-status {
  max-width: 4.5rem;
  font-size: 0.75rem;
}

.cmd-row.cmd-expanded {
  @apply rounded-b-none;
}

.cmd-chevron {
  @apply text-[10px] text-zinc-400 transition-transform duration-150 flex-shrink-0;
}

.cmd-chevron-open {
  transform: rotate(90deg);
}

.cmd-group-label {
  @apply flex-1 min-w-0 truncate text-xs font-medium text-zinc-600;
}

.cmd-status {
  @apply max-w-24 truncate text-right text-xs font-medium flex-shrink-0;
}

.cmd-status-running .cmd-status {
  @apply text-amber-600;
}

.cmd-status-ok .cmd-status {
  @apply text-emerald-600;
}

.cmd-status-error .cmd-status {
  @apply text-rose-600;
}

.cmd-group-wrap {
  display: none;
}

.cmd-group-wrap.cmd-group-visible {
  display: block;
}

.cmd-group-inner {
  @apply mb-1 flex min-h-0 flex-col gap-1 overflow-hidden pl-2;
}

.file-change-summary-block {
  @apply mt-3 flex flex-col gap-0;
}

.file-change-summary-block-inline {
  @apply mt-4;
}

.file-change-summary-row {
  @apply border-dashed;
}

.file-change-summary-label {
  @apply flex-1 min-w-0 truncate text-xs font-medium text-zinc-700;
}

.file-change-summary-status {
  @apply inline-flex max-w-28 items-center justify-end gap-1.5 text-right text-[11px] font-semibold text-zinc-500 flex-shrink-0;
}

.file-change-panel-inner {
  @apply mb-1 min-h-0 overflow-hidden pl-2;
}

.file-change-list {
  @apply m-0 flex list-none flex-col gap-0.5 rounded-xl border border-zinc-200 bg-white/80 p-1.5;
}

.file-change-item {
  @apply flex flex-wrap items-center gap-1.5 rounded-lg px-2 py-1 text-sm text-zinc-700;
}

.file-change-badge {
  @apply inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.08em];
}

.file-change-badge[data-operation='add'] {
  @apply bg-emerald-50 text-emerald-700;
}

.file-change-badge[data-operation='update'] {
  @apply bg-sky-50 text-sky-700;
}

.file-change-badge[data-operation='delete'] {
  @apply bg-rose-50 text-rose-700;
}

.file-change-badge[data-operation='move'] {
  @apply bg-amber-50 text-amber-700;
}

.file-change-path {
  @apply min-w-0 break-all font-mono text-[13px];
}

.file-change-path-button {
  @apply min-w-0 border-0 bg-transparent p-0 text-left font-mono text-[13px] text-[#0969da] hover:text-[#1f6feb] hover:underline underline-offset-2;
}

.file-change-arrow {
  @apply text-zinc-400;
}

.file-change-delta {
  @apply ml-auto inline-flex items-center gap-1.5 rounded-full bg-zinc-100 px-2 py-1 text-[11px] font-semibold text-zinc-600;
}

.file-change-actions {
  @apply mt-2 flex flex-wrap items-center justify-end gap-2;
}

.file-change-action-button {
  @apply inline-flex items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 py-1 text-xs font-medium text-zinc-700 transition hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-950 disabled:cursor-not-allowed disabled:opacity-60;
}

.file-change-action-icon {
  @apply text-sm;
}

.file-change-action-icon-redo {
  transform: scaleX(-1);
}

.file-change-action-error {
  @apply m-0 min-w-0 flex-1 text-xs text-rose-600;
}

.file-change-signed-count {
  @apply inline-flex items-center whitespace-nowrap;
}

.file-change-signed-count[data-tone='add'] {
  @apply text-emerald-600;
}

.file-change-signed-count[data-tone='remove'] {
  @apply text-rose-600;
}

.diff-viewer-backdrop {
  @apply fixed inset-0 bg-black/45 p-3 sm:p-6 flex items-center justify-center;
  z-index: var(--ui-z-fullscreen);
}

.diff-viewer-shell {
  @apply relative z-10 grid h-[min(88vh,920px)] w-[min(96vw,1320px)] grid-cols-1 overflow-hidden rounded-3xl border border-zinc-200 bg-white shadow-2xl lg:grid-cols-[320px_minmax(0,1fr)];
}

.diff-viewer-sidebar {
  @apply flex min-h-0 flex-col border-b border-zinc-200 bg-zinc-50 lg:border-b-0 lg:border-r;
}

.diff-viewer-sidebar-header {
  @apply flex items-center justify-between gap-3 border-b border-zinc-200 px-4 py-4;
}

.diff-viewer-sidebar-title {
  @apply m-0 text-sm font-semibold text-zinc-900;
}

.diff-viewer-sidebar-count {
  @apply m-0 text-xs font-medium text-zinc-500;
}

.diff-viewer-sidebar-list {
  @apply flex min-h-0 flex-col gap-2 overflow-y-auto p-3;
}

.diff-viewer-file-button {
  @apply flex w-full flex-col items-start gap-2 rounded-2xl border border-transparent bg-transparent px-3 py-3 text-left transition hover:border-zinc-200 hover:bg-white;
}

.diff-viewer-file-button[data-active='true'] {
  @apply border-sky-200 bg-white shadow-sm;
}

.diff-viewer-file-label {
  @apply break-all font-mono text-[13px] text-zinc-700;
}

.diff-viewer-file-delta {
  @apply inline-flex items-center rounded-full bg-zinc-100 px-2.5 py-1 text-[11px] font-medium text-zinc-600;
}

.diff-viewer-main {
  @apply flex min-h-0 flex-col bg-white;
}

.diff-viewer-toolbar {
  @apply flex items-start justify-between gap-4 border-b border-zinc-200 px-5 py-4;
}

.diff-viewer-toolbar-actions {
  @apply flex items-center gap-2 shrink-0;
}

.diff-viewer-title-wrap {
  @apply min-w-0;
}

.diff-viewer-title {
  @apply m-0 break-all text-base font-semibold text-zinc-900;
}

.diff-viewer-subtitle {
  @apply mt-1 mb-0 text-sm text-zinc-500;
}

.diff-viewer-close {
  @apply static shrink-0 border-zinc-200 bg-zinc-100 text-zinc-700;
}

.diff-viewer-mobile-files-button {
  @apply inline-flex items-center rounded-full border border-zinc-200 bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-700;
}

.diff-viewer-empty {
  @apply flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center;
}

.diff-viewer-empty-title {
  @apply m-0 text-base font-semibold text-zinc-900;
}

.diff-viewer-empty-text {
  @apply mt-2 max-w-2xl text-sm leading-relaxed text-zinc-500;
}

.diff-viewer-panel {
  @apply flex min-h-0 flex-1 flex-col;
}

.diff-viewer-meta {
  @apply border-b border-zinc-200 bg-zinc-50 px-5 py-2;
}

.diff-viewer-language {
  @apply inline-flex items-center rounded-full bg-zinc-200 px-2.5 py-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-zinc-700;
}

.diff-viewer-lines {
  @apply min-h-0 flex-1 overflow-auto bg-zinc-950;
}

.diff-viewer-line {
  display: grid;
  grid-template-columns: 4rem 4rem 2rem minmax(0, 1fr);
  align-items: stretch;
  min-width: fit-content;
}

.diff-viewer-line-number {
  @apply border-r border-zinc-800 px-3 py-1.5 text-right font-mono text-xs text-zinc-500 select-none;
}

.diff-viewer-line-marker {
  @apply border-r border-zinc-800 px-2 py-1.5 text-center font-mono text-xs text-zinc-500 select-none;
}

.diff-viewer-line-code {
  @apply block whitespace-pre px-3 py-1.5 font-mono text-[12px] leading-5 text-zinc-100;
}

.diff-viewer-line[data-kind='meta'] {
  @apply bg-zinc-900;
}

.diff-viewer-line[data-kind='meta'] .diff-viewer-line-code,
.diff-viewer-line[data-kind='meta'] .diff-viewer-line-marker {
  @apply text-sky-300;
}

.diff-viewer-line[data-kind='hunk'] {
  @apply bg-sky-950/40;
}

.diff-viewer-line[data-kind='hunk'] .diff-viewer-line-code,
.diff-viewer-line[data-kind='hunk'] .diff-viewer-line-marker {
  @apply text-sky-300;
}

.diff-viewer-line[data-kind='add'] {
  background: rgba(20, 83, 45, 0.38);
}

.diff-viewer-line[data-kind='add'] .diff-viewer-line-marker,
.diff-viewer-line[data-kind='add'] .diff-viewer-line-code {
  @apply text-emerald-200;
}

.diff-viewer-line[data-kind='remove'] {
  background: rgba(127, 29, 29, 0.32);
}

.diff-viewer-line[data-kind='remove'] .diff-viewer-line-marker,
.diff-viewer-line[data-kind='remove'] .diff-viewer-line-code {
  @apply text-rose-200;
}

.diff-viewer-line[data-kind='context'] {
  @apply bg-zinc-950;
}

.diff-viewer-line[data-kind='context'] .diff-viewer-line-code {
  @apply text-zinc-100;
}

.diff-viewer-mobile-sheet-backdrop {
  @apply absolute inset-0 z-20 bg-black/35 flex items-end;
}

.diff-viewer-mobile-sheet {
  @apply w-full max-h-[70vh] rounded-t-3xl bg-white shadow-2xl border-t border-zinc-200 flex flex-col overflow-hidden;
}

.diff-viewer-mobile-sheet-handle {
  @apply mx-auto mt-3 h-1.5 w-12 rounded-full bg-zinc-300;
}

.diff-viewer-mobile-sheet-header {
  @apply flex items-center justify-between gap-3 px-4 pt-3 pb-2 border-b border-zinc-200;
}

.diff-viewer-mobile-sheet-list {
  @apply flex min-h-0 flex-col gap-2 overflow-y-auto px-3 py-3;
}

.diff-viewer-sheet-enter-active {
  transition: opacity 180ms var(--ui-ease-out);
}

.diff-viewer-sheet-leave-active {
  transition: opacity 140ms var(--ui-ease-out);
}

.diff-viewer-sheet-enter-active .diff-viewer-mobile-sheet {
  transition: transform 220ms var(--ui-ease-drawer);
}

.diff-viewer-sheet-leave-active .diff-viewer-mobile-sheet {
  transition: transform 160ms var(--ui-ease-out);
}

.diff-viewer-sheet-enter-from,
.diff-viewer-sheet-leave-to {
  @apply opacity-0;
}

.diff-viewer-sheet-enter-from .diff-viewer-mobile-sheet,
.diff-viewer-sheet-leave-to .diff-viewer-mobile-sheet {
  transform: translateY(100%);
}

@media (max-width: 767px) {
  .diff-viewer-backdrop {
    @apply p-0 items-stretch;
  }

  .diff-viewer-shell {
    @apply h-[100dvh] w-screen rounded-none border-0 shadow-none;
  }

  .diff-viewer-main {
    @apply min-w-0;
  }

  .diff-viewer-toolbar {
    @apply sticky top-0 z-10 bg-white px-3 py-3;
  }

  .diff-viewer-title {
    @apply text-sm leading-5;
  }

  .diff-viewer-subtitle {
    @apply text-xs;
  }

  .diff-viewer-meta {
    @apply px-3 py-2;
  }

  .diff-viewer-language {
    @apply text-[11px];
  }

  .diff-viewer-line {
    grid-template-columns: 2.75rem 2.75rem 1.5rem minmax(0, 1fr);
  }

  .diff-viewer-line-number {
    @apply px-1.5 py-1 text-[11px];
  }

  .diff-viewer-line-marker {
    @apply px-1 py-1 text-[11px];
  }

  .diff-viewer-line-code {
    @apply px-2 py-1 text-xs leading-5;
  }
}

@media (hover: none), (pointer: coarse) {
  .worked-separator,
  .cmd-row,
  .file-change-path-button,
  .file-change-action-button,
  .message-code-copy-button,
  .plan-card-markdown :deep(.message-code-copy-button),
  .diff-viewer-file-button,
  .diff-viewer-mobile-files-button {
    min-height: 2.75rem;
  }

  .image-modal-close,
  .diff-viewer-close {
    min-width: 2.75rem;
    min-height: 2.75rem;
  }
}

@media (prefers-reduced-motion: reduce) {
  .worked-chevron,
  .cmd-chevron {
    transition: none;
  }

  .diff-viewer-sheet-enter-active,
  .diff-viewer-sheet-leave-active {
    transition: opacity 100ms linear;
  }

  .diff-viewer-sheet-enter-active .diff-viewer-mobile-sheet,
  .diff-viewer-sheet-leave-active .diff-viewer-mobile-sheet,
  .diff-viewer-sheet-enter-from .diff-viewer-mobile-sheet,
  .diff-viewer-sheet-leave-to .diff-viewer-mobile-sheet {
    transform: none;
    transition: none;
  }
}
</style>
