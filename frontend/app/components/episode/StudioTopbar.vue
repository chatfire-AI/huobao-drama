<template>
  <header class="studio-topbar">
    <!-- Left: Back + Studio Emblem + Drama Title + Episode Chip -->
    <div class="studio-topbar-main">
      <button class="topbar-back" :title="t('episode.topbar.back')" @click="$emit('back')">
        <ArrowLeft :size="14" :stroke-width="2.1" />
        <span>{{ t('episode.topbar.back') }}</span>
      </button>
      <span class="topbar-vsep" aria-hidden="true" />
      <div class="studio-identity">
        <span class="studio-emblem" aria-hidden="true">
          <Clapperboard :size="14" :stroke-width="2" />
        </span>
        <h1 class="studio-title" :title="dramaTitle">{{ dramaTitle }}</h1>
        <span class="studio-episode-chip">{{ t('episode.topbar.episodeN', { n: episodeNumber }) }}</span>
      </div>
    </div>

    <!-- Right: Contextual Model Picker + Studio Tools -->
    <div class="studio-topbar-side">
      <div class="studio-model-picks">
        <!-- Step 1 (Script): Text Model -->
        <ModelSelect
          v-if="activeStage === 'script' && textModelOptions.length"
          :model-value="chatModel"
          :label="t('common.serviceType.text')"
          :options="textModelOptions"
          :default-label="t('episode.model.defaultWith', { model: textModelOptions[0].model })"
          :show-config="textModelMultiCfg"
          @update:model-value="$emit('update:chatModel', $event)"
        />

        <!-- Step 2 (Assets): Text Model (for AI extract) + Image Model -->
        <template v-else-if="activeStage === 'assets'">
          <ModelSelect
            v-if="textModelOptions.length"
            :model-value="chatModel"
            :label="t('common.serviceType.text')"
            :options="textModelOptions"
            :default-label="t('episode.model.defaultWith', { model: textModelOptions[0].model })"
            :show-config="textModelMultiCfg"
            @update:model-value="$emit('update:chatModel', $event)"
          />
          <ModelSelect
            v-if="imageModelOptions.length"
            :model-value="imageModel"
            :label="t('common.serviceType.image')"
            :options="imageModelOptions"
            :default-label="t('episode.model.defaultWith', { model: imageModelOptions[0].model })"
            :show-config="imageModelMultiCfg"
            @update:model-value="$emit('update:imageModel', $event)"
          />
        </template>

        <!-- Step 3 (Videos): Text Model (for breakdown & video prompt) + Video Model + Resolution -->
        <template v-else-if="activeStage === 'videos'">
          <ModelSelect
            v-if="textModelOptions.length"
            :model-value="chatModel"
            :label="t('common.serviceType.text')"
            :options="textModelOptions"
            :default-label="t('episode.model.defaultWith', { model: textModelOptions[0].model })"
            :show-config="textModelMultiCfg"
            @update:model-value="$emit('update:chatModel', $event)"
          />
          <ModelSelect
            v-if="videoModelOptions.length"
            :model-value="videoModel"
            :label="t('common.serviceType.video')"
            :options="videoModelOptions"
            :default-label="t('episode.model.defaultWith', { model: videoModelOptions[0].model })"
            :show-config="videoModelMultiCfg"
            @update:model-value="$emit('update:videoModel', $event)"
          />
          <ModelSelect
            :model-value="episodeResolution"
            :label="t('episode.topbar.resolution')"
            :options="resolutionOptions"
            hide-default
            @update:model-value="$emit('update:episodeResolution', $event)"
          />
        </template>
      </div>

      <div class="studio-actions">
        <ThemeToggle />
        <LocaleSwitcher />
        <button class="btn btn-ghost btn-icon btn-sm tour-help-btn" :title="t('tour.helpTitle')" @click="$emit('startTour')">
          <CircleHelp :size="15" :stroke-width="1.8" />
        </button>
        <button class="btn btn-sm task-drawer-trigger" @click="$emit('openTasks')">
          <ListTodo :size="14" :stroke-width="1.9" />
          <span>{{ t('episode.topbar.tasks') }}</span>
          <span v-if="activeTaskCount" class="task-drawer-badge">{{ activeTaskCount }}</span>
        </button>
      </div>
    </div>
  </header>
</template>

<script setup lang="ts">
import { ArrowLeft, CircleHelp, Clapperboard, ListTodo } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'
import LocaleSwitcher from '~/components/LocaleSwitcher.vue'
import ThemeToggle from '~/components/ThemeToggle.vue'
import ModelSelect from '~/components/ModelSelect.vue'

withDefaults(defineProps<{
  dramaTitle: string
  episodeNumber: number
  activeStage?: string
  currentSubStageLabel: string
  pipelineProgress: number
  pipelineTotal: number
  roleCount: number
  shotCount: number
  chatModel: string
  imageModel: string
  videoModel: string
  episodeResolution: string
  textModelOptions: any[]
  imageModelOptions: any[]
  videoModelOptions: any[]
  resolutionOptions: any[]
  textModelMultiCfg: boolean
  imageModelMultiCfg: boolean
  videoModelMultiCfg: boolean
  activeTaskCount: number
}>(), {
  activeStage: 'script',
})

defineEmits<{
  (e: 'back'): void
  (e: 'update:chatModel', v: string): void
  (e: 'update:imageModel', v: string): void
  (e: 'update:videoModel', v: string): void
  (e: 'update:episodeResolution', v: string): void
  (e: 'startTour'): void
  (e: 'refresh'): void
  (e: 'openTasks'): void
}>()

const { t } = useI18n()
</script>
