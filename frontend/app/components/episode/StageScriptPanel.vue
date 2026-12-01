<template>
  <div class="content-panel script-wizard-panel">
    <!-- Step 1 Studio Header Bar -->
    <div class="wizard-step-bar">
      <div class="wizard-step-info">
        <span class="wizard-badge">STEP 01</span>
        <h2 class="wizard-step-title">{{ isZh ? '剧本创作工作台' : t('episode.stage.script') }}</h2>
        <span class="wizard-step-sep" aria-hidden="true" />
        <span class="wizard-step-desc">
          {{ isZh ? '左侧输入故事原文，一键由 AI 拆解场次与镜头动作；或跳过改写直接使用原文' : t('episode.script.emptyDesc') }}
        </span>
      </div>
      <div class="wizard-step-actions">
        <button
          v-if="hasFormattedScript"
          type="button"
          class="btn btn-sm"
          @click="rawCollapsed = !rawCollapsed"
        >
          <Columns2 :size="13" />
          {{ rawCollapsed ? (isZh ? '双栏对照' : 'Split View') : (isZh ? '专注剧本' : 'Focus Script') }}
        </button>
        <button v-if="episodeId" type="button" class="btn btn-sm" @click="$emit('openSnapshots')">
          <History :size="13" />
          {{ isZh ? '历史快照' : 'Snapshots' }}
        </button>
        <button
          type="button"
          class="btn btn-primary btn-sm"
          :disabled="!hasFormattedScript"
          :title="!hasFormattedScript ? (isZh ? '请先完成 AI 改写或点击「直接使用原文」' : '') : ''"
          @click="$emit('nextStep')"
        >
          {{ isZh ? '下一步：角色与场景' : t('episode.prod.assets') }}
          <ArrowRight :size="14" />
        </button>
      </div>
    </div>

    <!-- Full-Bleed Dual Screenplay Studio -->
    <div class="script-dual-grid" :class="{ 'is-single': rawCollapsed && hasFormattedScript }">
      <!-- Left Card: Raw Story Material -->
      <section v-if="!rawCollapsed || !hasFormattedScript" class="card script-pane-card is-source">
        <header class="script-card-head">
          <div class="script-card-title-group">
            <span class="pane-icon-box is-warm">
              <FileText :size="14" />
            </span>
            <div class="pane-title-stack">
              <strong class="script-card-title">{{ t('episode.script.raw') }}</strong>
              <span class="pane-sub">{{ isZh ? '小说章节 · 故事梗概 · 灵感片段' : 'Raw Story Input' }}</span>
            </div>
          </div>
          <div class="script-card-head-right">
            <span v-if="rawLen" class="char-pill">{{ t('episode.script.charCount', { n: rawLen }) }}</span>
            <button
              v-if="!localRaw.trim() && isZh"
              type="button"
              class="btn btn-sm sample-fill-btn"
              @click="fillSampleStory"
            >
              <WandSparkles :size="12" />
              填入示例
            </button>
            <button type="button" class="btn btn-sm" :disabled="!localRaw.trim()" @click="$emit('saveRaw')">
              {{ t('common.save') }}
            </button>
          </div>
        </header>

        <div class="script-editor-body">
          <textarea
            class="script-pane-textarea"
            :value="localRaw"
            :placeholder="t('episode.script.rawPlaceholder')"
            @input="$emit('update:localRaw', ($event.target as HTMLTextAreaElement).value)"
          />
        </div>

        <footer class="script-card-foot">
          <button
            type="button"
            class="btn btn-primary"
            :disabled="!localRaw.trim() || running"
            @click="$emit('rewrite')"
          >
            <Loader2 v-if="running && runningType === 'script_rewriter'" :size="14" class="animate-spin" />
            <Sparkles v-else :size="14" />
            {{ hasFormattedScript ? t('episode.script.rewriteAgain') : t('episode.script.startRewrite') }}
          </button>
          <button
            type="button"
            class="btn"
            :disabled="!localRaw.trim() || running"
            @click="$emit('skipRewrite')"
          >
            {{ isZh ? '直接使用原文进入下一步' : t('episode.script.skipRewrite') }}
            <ArrowRight :size="13" />
          </button>
          <span v-if="!localRaw.trim() && isZh" class="foot-inline-tip">
            先在上方粘贴文本即可点亮操作
          </span>
        </footer>
      </section>

      <!-- Right Card: Standard Formatted Screenplay -->
      <section class="card script-pane-card is-target">
        <header class="script-card-head">
          <div class="script-card-title-group">
            <span class="pane-icon-box is-indigo">
              <Sparkles :size="14" />
            </span>
            <div class="pane-title-stack">
              <strong class="script-card-title">{{ isZh ? 'AI 标准分镜剧本' : t('episode.script.rewrite') }}</strong>
              <span class="pane-sub">{{ isZh ? '自动拆解场次、环境、人物对白与镜头动作' : 'Formatted Screenplay' }}</span>
            </div>
          </div>
          <div class="script-card-head-right">
            <span v-if="scriptLen" class="tag tag-success">{{ t('episode.script.charCount', { n: scriptLen }) }}</span>
            <span v-else class="tag tag-accent">{{ isZh ? 'AI 自动排版' : 'AI Format' }}</span>
            <button
              v-if="!hasFormattedScript && !manualScriptMode"
              type="button"
              class="btn btn-sm"
              @click="manualScriptMode = true"
            >
              <PenLine :size="12" />
              {{ isZh ? '直接手写' : 'Manual' }}
            </button>
            <button
              v-if="hasFormattedScript"
              type="button"
              class="btn btn-sm"
              @click="$emit('saveScript')"
            >
              {{ t('common.save') }}
            </button>
          </div>
        </header>

        <!-- AI Rewriting Loading State -->
        <div v-if="running && runningType === 'script_rewriter'" class="script-empty-guide is-running">
          <div class="running-pulse-ring">
            <Loader2 :size="26" class="animate-spin" />
          </div>
          <div class="guide-title">{{ agentStepLabel || t('episode.script.rewriting') }}</div>
          <p class="guide-desc">{{ isZh ? 'AI 正在梳理人物关系、拆分场次并生成标准视觉剧本，请稍候…' : '' }}</p>
          <button type="button" class="btn btn-sm" @click="$emit('abort')">{{ t('common.cancel') }}</button>
        </div>

        <!-- Designed Screenplay Blueprint Showcase (When Empty) -->
        <div v-else-if="!hasFormattedScript && !manualScriptMode" class="script-blueprint-stage">
          <div class="blueprint-hero">
            <div class="blueprint-hero-badge">
              <Sparkles :size="20" />
            </div>
            <h3 class="blueprint-hero-title">{{ isZh ? 'AI 智能拆解为标准分镜剧本' : t('episode.script.emptyTitle') }}</h3>
            <p class="blueprint-hero-desc">
              {{ isZh
                ? '在左侧输入小说章节或故事大纲后点击「开始改写」，AI 将自动归纳场次环境、出场角色、景别运镜与人物对白。'
                : t('episode.script.emptyDesc') }}
            </p>
          </div>

          <div class="blueprint-flow">
            <span class="bp-step"><i class="bp-num">1</i>{{ isZh ? '输入故事原文' : 'Raw Story' }}</span>
            <ArrowRight :size="13" class="bp-arrow" />
            <span class="bp-step is-hi"><Sparkles :size="12" />{{ isZh ? 'AI 拆解场次与镜头' : 'AI Rewrite' }}</span>
            <ArrowRight :size="13" class="bp-arrow" />
            <span class="bp-step"><i class="bp-num">2</i>{{ isZh ? '提取角色与分镜' : 'Assets & Shots' }}</span>
          </div>

          <div class="blueprint-paper">
            <div class="bp-paper-head">
              <span class="bp-scene-tag">{{ isZh ? '第 1 场 · 夜 · 外 · 霓虹雨巷' : 'SCENE 01 · NIGHT · EXT.' }}</span>
              <span class="bp-demo-badge">{{ isZh ? '生成格式示意' : 'FORMAT PREVIEW' }}</span>
            </div>
            <div class="bp-paper-meta">
              <span><strong>{{ isZh ? '出场角色：' : 'Cast: ' }}</strong>{{ isZh ? '林深（冷峻侦探）、苏晚（神秘委托人）' : 'Lin Shen, Su Wan' }}</span>
            </div>
            <div class="bp-paper-lines">
              <p class="bp-action">{{ isZh ? '△ 【近景】连绵夜雨敲打透明雨伞，街角霓虹灯牌在积水中映出斑斓倒影。林深站在屋檐下抬起手腕看表。' : '△ Close-up: Neon reflections shimmer across rain-soaked pavement.' }}</p>
              <p class="bp-dialogue"><strong>{{ isZh ? '苏晚' : 'SU WAN' }}</strong>{{ isZh ? '（缓步走近，递出一封火漆信封）：只有你能查清三年前那场失踪案。' : ': Only you can uncover what happened three years ago.' }}</p>
              <p class="bp-action">{{ isZh ? '△ 【特写】林深目光凝住信封上的暗金色家徽，指尖微微收紧。' : '△ Extreme close-up: His eyes lock onto the crest.' }}</p>
            </div>
          </div>

          <div class="blueprint-foot-cta">
            <span class="dim">{{ isZh ? '已在外部写好标准剧本？' : 'Already have a formatted script?' }}</span>
            <button type="button" class="btn btn-sm" @click="manualScriptMode = true">
              <PenLine :size="12" />
              {{ isZh ? '切换为直接手写 / 粘贴标准剧本' : 'Write script directly' }}
            </button>
          </div>
        </div>

        <!-- Editable Formatted Screenplay -->
        <template v-else>
          <div class="script-editor-body">
            <textarea
              class="script-pane-textarea is-screenplay"
              :value="localScript"
              :placeholder="t('episode.script.scriptPlaceholder')"
              @input="$emit('update:localScript', ($event.target as HTMLTextAreaElement).value)"
              @blur="$emit('saveScript')"
            />
          </div>
          <footer class="script-card-foot is-right">
            <span class="foot-ready-hint">
              {{ isZh ? '失焦自动保存 · 确认剧本后即可自动提取角色、场景与道具' : '' }}
            </span>
            <button
              type="button"
              class="btn btn-primary"
              :disabled="!localScript.trim()"
              @click="$emit('nextStep')"
            >
              {{ isZh ? '保存并进入下一步：角色与场景' : t('episode.prod.assets') }}
              <ArrowRight :size="14" />
            </button>
          </footer>
        </template>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { ArrowRight, Columns2, FileText, History, Loader2, PenLine, Sparkles, WandSparkles } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'

const props = defineProps<{
  scriptStep: number
  episodeId: number
  localRaw: string
  localScript: string
  rawContent: string
  scriptContent: string
  rawLen: number
  scriptLen: number
  running: boolean
  runningType: string | null
  agentStepLabel: string
}>()

const emit = defineEmits<{
  (e: 'update:localRaw', v: string): void
  (e: 'update:localScript', v: string): void
  (e: 'saveRaw'): void
  (e: 'saveScript'): void
  (e: 'skipRewrite'): void
  (e: 'rewrite'): void
  (e: 'abort'): void
  (e: 'openSnapshots'): void
  (e: 'nextStep'): void
}>()

const { t, locale } = useI18n()
const isZh = computed(() => String(locale.value || 'zh').startsWith('zh'))
const rawCollapsed = ref(false)
const manualScriptMode = ref(false)

const hasFormattedScript = computed(() => Boolean(props.localScript?.trim() || props.scriptContent?.trim()))

function fillSampleStory() {
  const sample = `暴雨夜的旧城区霓虹闪烁。私家侦探林深站在“白噪音”咖啡馆屋檐下，手里捏着一枚停在十一点零五分的怀表。
一辆黑色轿车悄然停在积水路边，身穿米色风衣的苏晚撑着黑伞走下车，将一封印有暗金鸢尾花火漆的信封递到林深面前。
“三年前那场美术馆失火案，监控里最后出现的人根本不是馆长。”苏晚声音很轻，却带着不容置疑的冷静。
林深垂眸看着信封里露出的半张旧底片，瞳孔微缩——照片背影里的人，正戴着与他手中一模一样的怀表。`
  emit('update:localRaw', sample)
}
</script>
