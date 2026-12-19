<template>
  <div class="settings-page">
    <div class="settings-layout">
      <aside class="settings-nav">
        <div class="nav-group">
          <div class="nav-group-label">{{ t('settings.groupBase') }}</div>
          <button v-for="nt in baseTabs" :key="nt.id" :class="['nav-item', { active: tab === nt.id }]" @click="tab = nt.id">
            <component :is="nt.icon" :size="14" />
            {{ nt.label }}
          </button>
        </div>
      </aside>

      <div class="settings-content">

        <!-- ===== 通用（内容语言） ===== -->
        <div v-if="tab === 'general'" class="settings-scroll">
          <div class="settings-head">
            <h2 class="settings-title">{{ t('settings.general.title') }}</h2>
            <p class="settings-desc">{{ t('settings.general.desc') }}</p>
          </div>
          <section class="card svc-group">
            <div class="svc-group-head">
              <div class="svc-group-heading">
                <span class="svc-group-title">{{ t('settings.general.contentLanguage') }}</span>
                <div class="svc-group-sub">{{ t('settings.general.contentLanguageSub') }}</div>
              </div>
            </div>
            <div class="config-row">
              <div class="provider-badge" style="background:var(--accent-bg);color:var(--accent)"><Languages :size="15" /></div>
              <div class="config-main">
                <div class="config-line"><span class="config-name">{{ t('settings.general.languageLabel') }}</span></div>
                <div class="config-sub">{{ t('settings.general.languageNote') }}</div>
              </div>
              <div class="lang-picker">
                <button
                  v-for="l in contentLangOptions"
                  :key="l.value"
                  type="button"
                  :class="['lang-option', { on: contentLanguage === l.value }]"
                  @click="setContentLanguage(l.value)"
                >{{ l.label }}</button>
              </div>
            </div>
            <p class="config-empty">{{ t('settings.general.languageHint') }}</p>
          </section>

          <!-- AI 改写屏蔽词：避免剧本出现易触发下游内容审核的词 -->
          <section class="card svc-group">
            <div class="svc-group-head">
              <div class="svc-group-heading">
                <span class="svc-group-title">{{ t('settings.banned.title') }}</span>
                <div class="svc-group-sub">{{ t('settings.banned.sub') }}</div>
              </div>
            </div>
            <div class="banned-body">
              <textarea
                v-model="bannedText"
                class="textarea banned-textarea"
                rows="6"
                :placeholder="t('settings.banned.placeholder')"
              />
              <div class="banned-foot">
                <span class="config-sub">{{ t('settings.banned.hint', { n: bannedParsed.length }) }}</span>
                <button class="btn btn-sm btn-primary" :disabled="bannedSaving || !bannedDirty" @click="saveBannedWords">
                  <Loader2 v-if="bannedSaving" :size="12" class="animate-spin" />
                  {{ t('common.save') }}
                </button>
              </div>
            </div>
          </section>

          <!-- 外观主题 -->
          <section class="card svc-group">
            <div class="svc-group-head">
              <div class="svc-group-heading">
                <span class="svc-group-title">{{ t('settings.general.appearance') }}</span>
                <div class="svc-group-sub">{{ t('settings.general.appearanceSub') }}</div>
              </div>
            </div>
            <div class="config-row">
              <div class="provider-badge" style="background:var(--accent-bg);color:var(--accent)"><SunMoon :size="15" /></div>
              <div class="config-main">
                <div class="config-line"><span class="config-name">{{ t('settings.general.appearanceLabel') }}</span></div>
                <div class="config-sub">{{ t('settings.general.appearanceNote') }}</div>
              </div>
              <div class="lang-picker">
                <button
                  v-for="o in themeOptions"
                  :key="o.value"
                  type="button"
                  :class="['lang-option', { on: themeMode === o.value }]"
                  @click="setThemeMode(o.value)"
                >{{ o.label }}</button>
              </div>
            </div>
          </section>
        </div>

        <!-- ===== AI 服务配置 ===== -->
        <div v-if="tab === 'ai'" class="settings-scroll">
          <div class="settings-head">
            <h2 class="settings-title">{{ t('settings.ai.title') }}</h2>
            <p class="settings-desc">{{ t('settings.ai.desc') }}</p>
          </div>

          <!-- Compact Firemux Quick Setup Card (Preset Matrix Collapsed by Default) -->
          <section class="card quick-card">
            <div class="quick-card-head">
              <div class="setup-title">{{ t('settings.ai.quickTitle') }}</div>
              <span class="tag tag-accent">{{ t('settings.ai.recommended') }}</span>
              <a class="huobao-site-link ml-auto" :href="huobaoSiteUrl" target="_blank" rel="noopener noreferrer">
                {{ t('settings.ai.getKey') }}
                <ExternalLink :size="12" :stroke-width="1.8" />
              </a>
            </div>
            <div class="huobao-quick-row">
              <input v-model="huobaoApiKey" class="input" type="password" :placeholder="existingFiremuxDonor ? '留空将沿用现有 Firemux Key 同步模型，或输入新 Key 替换' : 'Huobao API Key'" />
              <div class="lang-picker">
                <button
                  type="button"
                  :class="['lang-option', { on: huobaoRegion === 'cn' }]"
                  @click="selectHuobaoRegion('cn')"
                >{{ t('settings.ai.regionCn') }}</button>
                <button
                  type="button"
                  :class="['lang-option', { on: huobaoRegion === 'com' }]"
                  @click="selectHuobaoRegion('com')"
                >{{ t('settings.ai.regionCom') }}</button>
              </div>
              <button class="btn btn-primary" :disabled="huobaoSaving" @click="applyHuobaoQuickConfig">
                <Loader2 v-if="huobaoSaving" :size="13" class="animate-spin" />
                <Sparkles v-else :size="13" />
                {{ !huobaoApiKey.trim() && existingFiremuxDonor ? (locale.startsWith('zh') ? '同步最新模型' : 'Sync Latest Models') : t('settings.ai.applyQuick') }}
              </button>
            </div>
            <div class="quick-catalog-toggle-row">
              <span class="quick-catalog-summary">
                {{ locale.startsWith('zh')
                  ? `预置 ${huobaoQuickConfigs.length} 个通道 · 文本 / 图片 / 视频共 ${quickTotalModels} 个最新模型`
                  : `${huobaoQuickConfigs.length} presets · ${quickTotalModels} models across Text / Image / Video` }}
              </span>
              <button type="button" class="quick-catalog-toggle" @click="showQuickCatalog = !showQuickCatalog">
                <span>{{ showQuickCatalog ? (locale.startsWith('zh') ? '收起预置清单' : 'Hide presets') : (locale.startsWith('zh') ? '查看预置清单' : 'View presets') }}</span>
                <ChevronDown :size="13" :class="{ 'is-open': showQuickCatalog }" />
              </button>
            </div>
            <div v-if="showQuickCatalog" class="hqm-grid">
              <div v-for="st in serviceTypes" :key="st.type" class="hqm-col">
                <div class="hqm-col-title">{{ st.label }}</div>
                <div v-for="(q, qi) in huobaoQuickConfigs.filter(x => x.service_type === st.type)" :key="q.name" class="hqm-group">
                  <div class="hqm-provider">
                    <img v-if="providerIconUrl(q.provider)" :src="providerIconUrl(q.provider)" class="hqm-provider-icon" alt="" />
                    <span>{{ q.provider }}</span>
                  </div>
                  <div class="hqm-chip-list">
                    <span v-for="(m, i) in q.model" :key="m" :class="['hqm-chip mono', { 'is-default': qi === 0 && i === 0 }]">
                      <span class="hqm-chip-name">{{ m }}</span>
                      <span v-if="formatFiremuxUnitBadge(m)" class="hqm-chip-price">{{ formatFiremuxUnitBadge(m) }}</span>
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </section>

          <!-- Unified Filter + Quick-Add Toolbar -->
          <div class="ai-filter-toolbar">
            <div class="lang-picker">
              <button
                type="button"
                :class="['lang-option', { on: aiTypeFilter === 'all' }]"
                @click="aiTypeFilter = 'all'"
              >
                {{ locale.startsWith('zh') ? '全部' : 'All' }} ({{ cfgs.length }})
              </button>
              <button
                v-for="st in serviceTypes"
                :key="st.type"
                type="button"
                :class="['lang-option', { on: aiTypeFilter === st.type }]"
                @click="aiTypeFilter = st.type"
              >
                {{ st.label }} ({{ byType(st.type).length }})
              </button>
            </div>
            <div class="ai-toolbar-actions">
              <button
                v-for="st in visibleServiceTypes"
                :key="st.type"
                type="button"
                class="btn btn-sm"
                @click="startAddCfg(st.type)"
              >
                <Plus :size="12" />
                {{ visibleServiceTypes.length === 1 ? t('common.add') : st.label }}
              </button>
            </div>
          </div>

          <div class="sections">
            <section v-for="st in visibleServiceTypes" :key="st.type" class="card svc-group">
              <div class="svc-group-head">
                <div class="svc-group-heading">
                  <span class="svc-group-title">{{ st.label }}</span>
                  <div class="svc-group-sub">{{ serviceMeta[st.type].desc }}</div>
                </div>
                <span v-if="countActive(st.type)" class="tag tag-accent">{{ t('settings.ai.activeCount', { n: countActive(st.type) }) }}</span>
                <button class="btn btn-ghost btn-sm ml-auto" @click="startAddCfg(st.type)"><Plus :size="13" /> {{ t('common.add') }}</button>
              </div>
              <div v-for="c in byType(st.type)" :key="c.id" class="ai-config-row" :class="{ 'is-disabled': !c.is_active }">
                <div class="config-row-top">
                  <div class="provider-badge" :class="{ 'has-icon': !!providerIconUrl(c.provider) }" :data-provider="c.provider">
                    <img v-if="providerIconUrl(c.provider)" class="provider-badge-icon" :src="providerIconUrl(c.provider)" alt="" />
                    <template v-else>{{ c.provider.slice(0, 1).toUpperCase() }}</template>
                  </div>
                  <div class="config-header-info">
                    <div class="config-line">
                      <span class="config-name">{{ c.name || `${c.provider}-${c.service_type}` }}</span>
                      <span :class="['tag', (c.has_api_key || c.api_key) ? 'tag-success' : 'tag-error']">{{ (c.has_api_key || c.api_key) ? t('settings.ai.hasKey') : t('settings.ai.noKey') }}</span>
                      <span v-if="c.api_key_masked" class="tag mono">{{ c.api_key_masked }}</span>
                      <span v-if="isFiremuxConfig(c)" class="tag tag-firemux">Firemux</span>
                      <span v-if="!c.is_active" class="tag">{{ t('settings.common.disabled') }}</span>
                    </div>
                    <div class="config-sub mono truncate">{{ c.base_url || t('settings.ai.noBaseUrl') }}</div>
                  </div>
                  <div class="config-row-actions">
                    <button v-if="st.type === 'text'" class="btn btn-ghost btn-sm" @click="testExistingCfg(c)">{{ t('settings.ai.test') }}</button>
                    <label class="config-switch">
                      <input type="checkbox" class="sr-only" :checked="c.is_active" :disabled="!!togglingCfgIds[c.id]" @change="toggleCfg(c)">
                      <span class="switch" :class="{ on: c.is_active }"></span>
                    </label>
                    <button class="btn btn-ghost btn-icon btn-sm" @click="startEditCfg(c)"><Pencil :size="13" /></button>
                    <button class="btn btn-danger btn-icon btn-sm" :disabled="!!deletingCfgIds[c.id]" @click="delCfg(c.id)"><Trash2 :size="13" /></button>
                  </div>
                </div>
                <div class="config-models">
                  <button
                    v-for="item in visibleModelItemsOf(c)" :key="item.name" type="button"
                    :class="['cfg-model-chip mono', { 'is-default': isDefaultModel(st.type, c, item.name) }]"
                    :title="isDefaultModel(st.type, c, item.name) ? t('settings.ai.currentDefault') : t('settings.ai.setDefault')"
                    @click="setDefaultModel(st.type, c, item.name)"
                  >
                    <Star v-if="isDefaultModel(st.type, c, item.name)" :size="9" class="cfg-model-star" />
                    <span class="cfg-model-name">{{ item.name }}</span>
                    <span v-if="item.badge" class="cfg-model-price">{{ item.badge }}</span>
                  </button>
                  <button
                    v-if="(c.model?.length || 0) > MODEL_FOLD_LIMIT"
                    type="button"
                    class="cfg-model-more"
                    @click="toggleExpandModels(c.id)"
                  >
                    {{ expandedCfgModels[c.id]
                      ? (locale.startsWith('zh') ? '收起' : 'Less')
                      : `+${c.model.length - MODEL_FOLD_LIMIT} ${locale.startsWith('zh') ? '展开' : 'more'}` }}
                  </button>
                </div>
              </div>
              <p v-if="!byType(st.type).length" class="config-empty">{{ t('settings.common.empty') }}</p>
            </section>
          </div>
        </div>

        <!-- ===== 风格预设 ===== -->
        <div v-else-if="tab === 'styles'" class="settings-scroll">
          <div class="settings-head">
            <h2 class="settings-title">{{ t('settings.styles.title') }}</h2>
            <p class="settings-desc">{{ t('settings.styles.desc') }}</p>
          </div>
          <section class="card svc-group">
            <div class="svc-group-head">
              <div class="svc-group-heading">
                <span class="svc-group-title">{{ t('settings.styles.allTitle') }}</span>
                <div class="svc-group-sub">{{ t('settings.styles.count', { active: stylePresets.filter(p => p.is_active).length, total: stylePresets.length }) }}</div>
              </div>
              <button class="btn btn-ghost btn-sm ml-auto" @click="startAddStyle"><Plus :size="13" /> {{ t('common.add') }}</button>
            </div>
            <div v-for="p in stylePresets" :key="p.id" class="config-row">
              <div class="provider-badge style-badge"><Palette :size="15" /></div>
              <div class="config-main">
                <div class="config-line">
                  <span class="config-name">{{ p.name }}</span>
                  <span class="tag mono">{{ p.value }}</span>
                  <span v-if="!p.is_active" class="tag">{{ t('settings.common.disabled') }}</span>
                </div>
                <div class="config-sub mono truncate">{{ p.prompt }}</div>
                <div v-if="p.description" class="config-sub truncate">{{ p.description }}</div>
              </div>
              <label class="config-switch">
                <input type="checkbox" class="sr-only" :checked="p.is_active" @change="toggleStyle(p)">
                <span class="switch" :class="{ on: p.is_active }"></span>
              </label>
              <button class="btn btn-ghost btn-icon btn-sm" @click="startEditStyle(p)"><Pencil :size="13" /></button>
              <button class="btn btn-danger btn-icon btn-sm" @click="styleToDelete = p"><Trash2 :size="13" /></button>
            </div>
            <p v-if="!stylePresets.length" class="config-empty">{{ t('settings.styles.empty') }}</p>
          </section>
        </div>

        <!-- ===== 存储位置 ===== -->
        <div v-else-if="tab === 'storage'" class="settings-scroll">
          <div class="settings-head">
            <h2 class="settings-title">{{ t('settings.storage.title') }}</h2>
            <p class="settings-desc">{{ t('settings.storage.desc') }}</p>
          </div>
          <section class="card svc-group">
            <div class="svc-group-head">
              <div class="svc-group-heading">
                <span class="svc-group-title">{{ t('settings.storage.currentDir') }}</span>
                <div v-if="storageInfo?.computedAt" class="svc-group-sub">{{ t('settings.storage.computedAt', { time: new Date(storageInfo.computedAt).toLocaleString() }) }}</div>
              </div>
              <button v-if="isDesktopMode" class="btn btn-primary btn-sm ml-auto" :disabled="migrating" @click="pickTarget">
                <HardDrive :size="13" /> {{ t('settings.storage.changeLocation') }}
              </button>
            </div>
            <div class="config-row">
              <div class="provider-badge style-badge"><HardDrive :size="15" /></div>
              <div class="config-main">
                <div class="config-line"><span class="config-name">{{ t('settings.storage.dataDir') }}</span><span class="tag mono">{{ storageInfo?.mode === 'desktop' ? t('settings.storage.desktopMode') : t('settings.storage.serverMode') }}</span></div>
                <div class="config-sub mono truncate">{{ storageInfo?.dataDir || t('common.loading') }}</div>
                <div class="config-sub mono truncate">{{ storageInfo?.sqlitePath || '' }}</div>
              </div>
            </div>
            <div v-if="storageInfo?.usage" class="config-row">
              <div class="provider-badge style-badge"><Database :size="15" /></div>
              <div class="config-main">
                <div class="config-line">
                  <span class="config-name">{{ t('settings.storage.totalUsage', { size: formatBytes(storageInfo.usage.total) }) }}</span>
                  <span v-if="storageInfo.usageStale" class="tag">{{ t('settings.storage.counting') }}</span>
                </div>
                <div class="storage-breakdown">
                  <span class="tag mono">{{ t('settings.storage.breakdown.db') }} {{ formatBytes(storageInfo.usage.db) }}</span>
                  <span class="tag mono">{{ t('settings.storage.breakdown.images') }} {{ formatBytes(storageInfo.usage.images) }}</span>
                  <span class="tag mono">{{ t('settings.storage.breakdown.videos') }} {{ formatBytes(storageInfo.usage.videos) }}</span>
                  <span class="tag mono">{{ t('settings.storage.breakdown.merged') }} {{ formatBytes(storageInfo.usage.merged) }}</span>
                  <span class="tag mono">{{ t('settings.storage.breakdown.uploads') }} {{ formatBytes(storageInfo.usage.uploads) }}</span>
                  <span v-if="storageInfo.usage.temp" class="tag mono">{{ t('settings.storage.breakdown.temp') }} {{ formatBytes(storageInfo.usage.temp) }}</span>
                  <span v-if="storageInfo.usage.other" class="tag mono">{{ t('settings.storage.breakdown.other') }} {{ formatBytes(storageInfo.usage.other) }}</span>
                </div>
                <div v-if="storageInfo.freeBytes != null" class="config-sub">{{ t('settings.storage.diskFree', { size: formatBytes(storageInfo.freeBytes) }) }}</div>
              </div>
            </div>
            <p class="config-empty">{{ t('settings.storage.note') }}</p>
            <p v-if="!isDesktopMode" class="config-empty">{{ t('settings.storage.serverNote') }}</p>
          </section>
          <StorageGcCard @cleaned="loadStorage" />
          <MediaRelayCard />
        </div>

        <!-- ===== 关于更新 ===== -->
        <div v-else-if="tab === 'about'" class="settings-scroll">
          <div class="settings-head">
            <h2 class="settings-title">{{ t('settings.about.title') }}</h2>
            <p class="settings-desc">{{ t('settings.about.desc') }}</p>
          </div>
          <section class="card svc-group">
            <div class="svc-group-head">
              <div class="svc-group-heading">
                <span class="svc-group-title">{{ t('settings.about.currentVersion', { v: updateState?.currentVersion || '…' }) }}</span>
                <div v-if="updateState?.latestVersion" class="svc-group-sub">{{ t('settings.about.latestVersion', { v: updateState.latestVersion }) }}</div>
              </div>
              <button class="btn btn-primary btn-sm ml-auto" :disabled="updateChecking" @click="checkUpdate">
                <Loader2 v-if="updateChecking" :size="13" class="animate-spin" />
                <RefreshCw v-else :size="13" />
                {{ t('settings.about.check') }}
              </button>
            </div>

            <div v-if="updateState?.status === 'up-to-date'" class="config-row">
              <div class="provider-badge style-badge"><Check :size="15" /></div>
              <div class="config-main"><div class="config-line"><span class="config-name">{{ t('settings.about.upToDate') }}</span></div></div>
            </div>
            <div v-else-if="updateState?.status === 'available' || updateState?.status === 'downloading'" class="config-row">
              <div class="provider-badge style-badge"><Sparkles :size="15" /></div>
              <div class="config-main">
                <div class="config-line"><span class="config-name">{{ t('settings.about.found', { v: updateState.latestVersion }) }}</span></div>
                <div v-if="updateState.notes" class="config-sub">{{ updateState.notes }}</div>
                <div v-if="updateState.status === 'downloading' || updateDownloading" class="update-bar">
                  <div class="update-bar-fill" :style="{ width: `${updateProgress}%` }"></div>
                </div>
                <!-- 服务器手动模式：无 Watchtower，给出更新命令 -->
                <div v-if="!desktopBridge && serverUpdateMode === 'manual'" class="config-sub">
                  {{ t('settings.about.serverManualHint') }} <span class="mono">docker compose pull && docker compose up -d</span>
                </div>
              </div>
              <!-- 桌面版：下载更新包 -->
              <button v-if="desktopBridge" class="btn btn-primary btn-sm" :disabled="updateDownloading" @click="downloadUpdate">
                <Loader2 v-if="updateDownloading" :size="13" class="animate-spin" />
                <Download v-else :size="13" />
                {{ updateDownloading ? t('settings.about.downloading', { p: updateProgress }) : t('settings.about.download') }}
              </button>
              <!-- 服务器 + Watchtower：一键触发拉镜像重建 -->
              <button v-else-if="serverUpdateMode === 'watchtower'" class="btn btn-primary btn-sm" :disabled="updateApplying" @click="applyUpdate">
                <Loader2 v-if="updateApplying" :size="13" class="animate-spin" />
                <Download v-else :size="13" />
                {{ t('settings.about.serverApply') }}
              </button>
            </div>
            <div v-else-if="updateState?.status === 'downloaded'" class="config-row">
              <div class="provider-badge style-badge"><Download :size="15" /></div>
              <div class="config-main">
                <div class="config-line"><span class="config-name">{{ t('settings.about.ready') }}</span></div>
                <div class="config-sub">{{ t('settings.about.readyDesc') }}</div>
              </div>
              <button class="btn btn-primary btn-sm" :disabled="updateApplying" @click="applyUpdate">
                <Loader2 v-if="updateApplying" :size="13" class="animate-spin" />
                {{ t('settings.about.restartInstall') }}
              </button>
            </div>
            <div v-else-if="updateState?.status === 'error'" class="config-row">
              <div class="provider-badge style-badge"><RefreshCw :size="15" /></div>
              <div class="config-main">
                <div class="config-line">
                  <span class="config-name">
                    {{ updateState?.latestVersion ? (locale.startsWith('zh') ? '更新失败' : 'Update failed') : t('settings.about.checkFailed') }}
                  </span>
                </div>
                <div class="config-sub">{{ updateState.error }}</div>
              </div>
              <button class="btn btn-ghost btn-sm" @click="checkUpdate">{{ t('settings.about.retry') }}</button>
            </div>
            <p v-else class="config-empty">{{ t('settings.about.empty') }}</p>
          </section>
          <p v-if="desktopBridge" class="config-empty">{{ t('settings.about.note') }}</p>
          <p v-else class="config-empty">{{ t('settings.about.serverNote') }}</p>
        </div>

        <!-- ===== Agent 配置（左侧 tab 切换，Prompt 与 Skills 整合在同一 Agent 下） ===== -->
        <div v-else-if="tab === 'agents'" class="skills-layout">
          <!-- Agent 左侧 tab 列表 -->
          <aside class="skills-agent-list">
            <div class="skills-agent-title">{{ t('settings.skills.agentList') }}</div>
            <button
              v-for="a in agentDefs"
              :key="a.type"
              :class="['skills-agent-item', { active: selectedAgent === a.type }]"
              @click="selectAgent(a.type)"
            >
              <span class="agent-type-badge">{{ a.icon }}</span>
              <span class="skills-agent-label">{{ a.label }}</span>
              <span v-if="agentSkillCount(a.type) > 0" class="skill-count-badge">{{ agentSkillCount(a.type) }}</span>
            </button>
          </aside>

          <!-- 右侧主区域 -->
          <div class="settings-scroll skills-main">
            <div class="settings-head skills-head">
              <span class="agent-type-badge skills-head-badge">{{ selectedAgentIcon }}</span>
              <div class="skills-head-copy">
                <h2 class="settings-title">{{ selectedAgentLabel }}</h2>
                <div class="dim" style="font-size:12px;margin-top:2px;display:flex;align-items:center;gap:6px">
                  {{ selectedAgentType }}
                  <span v-if="getAgentCfg(selectedAgent) && !getAgentCfg(selectedAgent).is_default" class="tag tag-success">{{ t('settings.common.custom') }}</span>
                  <span v-else class="tag">{{ t('common.default') }}</span>
                </div>
              </div>
              <button v-if="agentPane === 'skills'" class="btn btn-primary btn-sm ml-auto" @click="startAddSkill">
                <Plus :size="13" /> {{ t('settings.skills.add') }}
              </button>
            </div>

            <!-- Prompt 面板（子 tab 作为卡片头，与卡片同宽对齐） -->
            <div v-if="agentPane === 'prompt'" class="card agent-card">
              <div class="agent-pane-tabs">
                <div class="agent-pane-tabs-nav">
                  <button :class="['agent-pane-tab', { active: agentPane === 'prompt' }]" @click="agentPane = 'prompt'">System Prompt</button>
                  <button :class="['agent-pane-tab', { active: agentPane === 'skills' }]" @click="agentPane = 'skills'">
                    Skills<template v-if="agentSkillCount(selectedAgent) > 0"> ({{ agentSkillCount(selectedAgent) }})</template>
                  </button>
                </div>
                <span class="agent-lang-follow dim">
                  {{ t('settings.agents.followContentLang', { lang: contentLangLabel }) }}
                </span>
              </div>
              <div class="agent-card-body">
                <label class="field">
                  <span class="field-label">System Prompt <span class="dim">({{ t('settings.agents.promptHint', { file: promptFileName }) }})</span>
                    <span v-if="agentPromptFallback" class="tag agent-fallback-tag">{{ t('settings.agents.langFallback') }}</span>
                  </span>
                  <textarea v-model="agentForm.system_prompt" class="textarea agent-prompt-input" rows="16" :placeholder="t('settings.agents.promptPlaceholder')" />
                </label>
                <div class="agent-card-foot">
                  <button class="btn btn-ghost btn-sm" @click="resetAgentPrompt(selectedAgent)">{{ t('settings.agents.reset') }}</button>
                  <span v-if="agentSaved === selectedAgent" class="tag tag-success" style="margin-left:8px">
                    <Check :size="10" /> {{ t('common.saved') }}
                  </span>
                  <button class="btn btn-primary btn-sm ml-auto" :disabled="agentSaving" @click="saveAgentCfg(selectedAgent)">
                    <Loader2 v-if="agentSaving" :size="12" class="animate-spin" />
                    {{ t('common.save') }}
                  </button>
                </div>
              </div>
            </div>

            <!-- Skills 面板（子 tab 同为卡片头） -->
            <template v-else>
              <div class="agent-pane-tabs-wrap card">
                <div class="agent-pane-tabs">
                  <div class="agent-pane-tabs-nav">
                    <button :class="['agent-pane-tab', { active: agentPane === 'prompt' }]" @click="agentPane = 'prompt'">System Prompt</button>
                    <button :class="['agent-pane-tab', { active: agentPane === 'skills' }]" @click="agentPane = 'skills'">
                      Skills<template v-if="agentSkillCount(selectedAgent) > 0"> ({{ agentSkillCount(selectedAgent) }})</template>
                    </button>
                  </div>
                  <span class="agent-lang-follow dim">
                    {{ t('settings.agents.followContentLang', { lang: contentLangLabel }) }}
                  </span>
                </div>
              </div>
              <p class="settings-desc" style="margin-top:0">{{ t('settings.skills.desc') }}</p>

              <!-- 无 skill 提示 -->
              <div v-if="!currentSkills.length" class="card skills-empty">
                <div class="skills-empty-icon">
                  <FileText :size="24" />
                </div>
                <div class="skills-empty-title">{{ t('settings.skills.emptyTitle') }}</div>
                <div class="skills-empty-desc">{{ t('settings.skills.emptyDesc') }}</div>
              </div>

              <!-- Skill 列表 -->
              <div class="skill-list" v-else>
                <div v-for="s in currentSkills" :key="s.id" class="card skill-card">
                  <div class="skill-card-head" @click="toggleSkillEdit(s.id)">
                    <FileText :size="14" style="color:var(--accent);flex-shrink:0" />
                    <div style="flex:1;min-width:0">
                      <div style="font-weight:600;font-size:13px">{{ s.name }}</div>
                      <div class="dim" style="font-size:11px">{{ s.description }}</div>
                    </div>
                    <button class="btn btn-danger btn-icon btn-sm" style="margin-right:4px" @click.stop="skillToDelete = s.id">
                      <Trash2 :size="13" />
                    </button>
                    <ChevronDown :size="14" :style="{ transform: editingSkill === s.id ? 'rotate(180deg)' : '', transition: '0.2s' }" />
                  </div>
                  <div v-if="editingSkill === s.id" class="skill-card-body">
                    <textarea
                      v-model="skillContent"
                      class="textarea mono skill-content-input"
                      rows="20"
                      style="font-size:12px;line-height:1.6"
                      :placeholder="t('settings.skills.contentPlaceholder')"
                    />
                    <div class="skill-card-foot">
                      <span class="dim" style="font-size:11px">skills/{{ s.id }}/{{ skillFileName }}</span>
                      <span v-if="skillContentFallback" class="tag agent-fallback-tag">{{ t('settings.agents.langFallback') }}</span>
                      <span v-if="skillSaved === s.id" class="tag tag-success" style="margin-left:8px">
                        <Check :size="10" /> {{ t('common.saved') }}
                      </span>
                      <button class="btn btn-primary btn-sm ml-auto" :disabled="skillSaving" @click="saveSkill(s.id)">
                        <Loader2 v-if="skillSaving" :size="12" class="animate-spin" />
                        {{ t('common.save') }}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            </template>
          </div>
        </div>
      </div>
    </div>

    <!-- AI Config Dialog -->
    <div v-if="cfgDialog" class="overlay" @click.self="cfgDialog = false">
      <form class="dialog config-dialog" @submit.prevent="saveCfg">
        <div class="dialog-head">
          <div>
            <div class="dialog-title">{{ cfgEditId ? t('settings.cfg.editTitle') : t('settings.cfg.addTitle', { type: serviceMeta[cfgForm.service_type].label }) }}</div>
            <div class="dialog-sub">{{ t('settings.cfg.sub') }}</div>
          </div>
          <span class="tag tag-accent ml-auto">{{ serviceMeta[cfgForm.service_type].label }}</span>
        </div>
        <div class="dialog-body config-dialog-body">
          <div class="preset-picker">
            <button
              v-for="preset in presetsByType(cfgForm.service_type)"
              :key="`${cfgForm.service_type}-${preset.provider}`"
              type="button"
              class="preset-pill"
              @click="applyProviderPreset(cfgForm.service_type, preset.provider)"
            >
              {{ preset.label }}
            </button>
          </div>
          <label class="field">
            <span class="field-label">{{ t('settings.cfg.name') }}</span>
            <input v-model="cfgForm.name" class="input" :placeholder="t('settings.cfg.namePlaceholder')" />
          </label>
          <label class="field"><span class="field-label">{{ t('settings.cfg.provider') }}</span>
            <BaseSelect v-model="cfgForm.provider" :options="providerSelectOptions" :placeholder="t('settings.cfg.providerPlaceholder')" searchable />
          </label>
          <label class="field">
            <span class="field-label">{{ t('settings.cfg.priority') }}</span>
            <input v-model.number="cfgForm.priority" class="input" type="number" min="0" max="999" />
            <span class="field-hint">{{ t('settings.cfg.priorityHint') }}</span>
          </label>
          <label class="field">
            <span class="field-label">API Key</span>
            <input v-model="cfgForm.api_key" class="input" type="password" :placeholder="cfgForm.api_key_masked ? `${cfgForm.api_key_masked} (留空保持原密钥)` : 'sk-...'" />
          </label>
          <label class="field"><span class="field-label">Base URL</span><input v-model="cfgForm.base_url" class="input" placeholder="https://..." /></label>
          <div class="field">
            <span class="field-label">{{ t('settings.cfg.models') }}</span>
            <div v-if="cfgForm.models.length" class="model-chips">
              <span
                v-for="(m, i) in cfgForm.models" :key="`${m}-${i}`"
                :class="['model-chip', { 'is-default': i === 0 }]"
                :title="t('settings.cfg.modelChipHint')"
                @click="pinModelTop(i)"
              >
                {{ m }}<em v-if="i === 0">{{ t('common.default') }}</em>
                <button type="button" class="model-chip-x" :title="t('common.delete')" @click.stop="removeModel(i)"><X :size="11" /></button>
              </span>
            </div>
            <div class="model-add-row">
              <input
                v-model="modelInput" class="input" :placeholder="t('settings.cfg.modelPlaceholder')"
                @keydown.enter.prevent="addModel"
                @paste="onModelPaste"
              />
              <button type="button" class="btn btn-sm" :disabled="!modelInput.trim()" @click="addModel">{{ t('common.add') }}</button>
            </div>
            <span class="field-hint">{{ t('settings.cfg.modelsHint') }}</span>
          </div>
          <label v-if="cfgForm.service_type === 'text'" class="field">
            <span class="field-label">Temperature <span class="dim">({{ t('settings.cfg.tempHint') }})</span></span>
            <input v-model="cfgForm.temperature" class="input" type="number" step="0.1" min="0" max="2" :placeholder="t('settings.cfg.tempPlaceholder')" />
            <span class="field-hint">{{ t('settings.cfg.tempNote') }}</span>
          </label>
          <div v-if="cfgTestResult" class="test-result" :class="{ ok: cfgTestResult.reachable, bad: !cfgTestResult.reachable }">
            <div class="test-result-head">
              <span class="tag" :class="cfgTestResult.reachable ? 'tag-success' : 'tag-error'">{{ cfgTestResult.status || 'ERROR' }}</span>
              <span>{{ cfgTestResult.message }}</span>
            </div>
            <div class="mono test-result-url">{{ cfgTestResult.method }} {{ cfgTestResult.url }}</div>
            <div v-if="cfgTestResult.response_preview" class="mono test-result-preview">{{ cfgTestResult.response_preview }}</div>
          </div>
        </div>
        <div class="dialog-foot">
          <button type="button" class="btn btn-ghost test-draft-btn" :disabled="cfgTesting" @click="testDraftCfg">
            <Loader2 v-if="cfgTesting" :size="12" class="animate-spin" />
            <span v-else>{{ t('settings.cfg.test') }}</span>
          </button>
          <button type="button" class="btn" @click="cfgDialog = false">{{ t('common.cancel') }}</button>
          <button type="submit" class="btn btn-primary">{{ t('common.save') }}</button>
        </div>
      </form>
    </div>

    <!-- Add Skill Dialog -->
    <div v-if="addSkillDialog" class="overlay" @click.self="!creatingSkill && (addSkillDialog = false)">
      <form class="dialog skill-dialog" @submit.prevent="confirmAddSkill">
        <div class="dialog-head">
          <div class="dialog-title">{{ t('settings.skills.addTitle', { agent: selectedAgentLabel }) }}</div>
        </div>
        <div class="dialog-body skill-dialog-body">
          <label class="field">
            <span class="field-label">{{ t('settings.skills.dirName') }} <span class="dim">({{ t('settings.skills.dirNameHint') }})</span></span>
            <input v-model="newSkillForm.id" class="input mono" :placeholder="t('settings.skills.dirNamePlaceholder')" :disabled="creatingSkill" />
            <span v-if="skillIdError" class="field-hint skill-id-error">{{ skillIdError }}</span>
            <span v-else-if="normalizedSkillSegment" class="field-hint mono">
              skills/{{ skillDirOf(selectedAgent) }}/{{ normalizedSkillSegment }}/SKILL.md
            </span>
          </label>
          <label class="field">
            <span class="field-label">{{ t('settings.skills.name') }}</span>
            <input v-model="newSkillForm.name" class="input" :placeholder="t('settings.skills.namePlaceholder')" :disabled="creatingSkill" />
          </label>
          <label class="field">
            <span class="field-label">{{ t('settings.skills.description') }}</span>
            <input v-model="newSkillForm.description" class="input" :placeholder="t('settings.skills.descPlaceholder')" :disabled="creatingSkill" />
          </label>
        </div>
        <div class="dialog-foot">
          <button type="button" class="btn" :disabled="creatingSkill" @click="addSkillDialog = false">{{ t('common.cancel') }}</button>
          <button type="submit" class="btn btn-primary" :disabled="creatingSkill || !normalizedSkillSegment || !!skillIdError">
            <Loader2 v-if="creatingSkill" :size="12" class="animate-spin" />
            {{ t('settings.skills.create') }}
          </button>
        </div>
      </form>
    </div>

    <!-- Style Preset Dialog -->
    <div v-if="styleDialog" class="overlay" @click.self="styleDialog = false">
      <form class="dialog config-dialog" @submit.prevent="saveStyle">
        <div class="dialog-head">
          <div>
            <div class="dialog-title">{{ styleEditId ? t('settings.styleDialog.editTitle') : t('settings.styleDialog.addTitle') }}</div>
            <div class="dialog-sub">{{ t('settings.styleDialog.sub') }}</div>
          </div>
          <span class="tag tag-accent ml-auto"><Palette :size="12" /> {{ t('settings.styleDialog.tag') }}</span>
        </div>
        <div class="dialog-body config-dialog-body">
          <label class="field">
            <span class="field-label">{{ t('settings.styleDialog.name') }} <span class="required">*</span></span>
            <input v-model="styleForm.name" class="input" :placeholder="t('settings.styleDialog.namePlaceholder')" />
          </label>
          <label class="field">
            <span class="field-label">{{ t('settings.styleDialog.key') }} <span class="required">*</span></span>
            <input v-model="styleForm.value" class="input mono" :placeholder="t('settings.styleDialog.keyPlaceholder')" :disabled="!!styleEditId" />
            <span class="field-hint">{{ t('settings.styleDialog.keyHint') }}</span>
          </label>
          <label class="field">
            <span class="field-label">{{ t('settings.styleDialog.prompt') }} <span class="required">*</span></span>
            <textarea v-model="styleForm.prompt" class="textarea" rows="3" :placeholder="t('settings.styleDialog.promptPlaceholder')"></textarea>
          </label>
          <label class="field">
            <span class="field-label">{{ t('settings.styleDialog.description') }}</span>
            <input v-model="styleForm.description" class="input" :placeholder="t('settings.styleDialog.descPlaceholder')" />
          </label>
          <label class="field">
            <span class="field-label">{{ t('settings.styleDialog.sort') }}</span>
            <input v-model.number="styleForm.sort_order" class="input" type="number" min="0" max="999" />
          </label>
        </div>
        <div class="dialog-foot">
          <button type="button" class="btn" @click="styleDialog = false">{{ t('common.cancel') }}</button>
          <button type="submit" class="btn btn-primary">{{ t('common.save') }}</button>
        </div>
      </form>
    </div>
    <!-- 迁移确认（自建 dialog：ConfirmDialog 的删除语义/Enter 快捷键不合此处） -->
    <div v-if="migrateDialog" class="overlay" @click.self="!migrating && (migrateDialog = false)">
      <form class="dialog" @submit.prevent="startMigrate">
        <div class="dialog-head"><span class="dialog-title">{{ t('settings.migrate.title') }}</span></div>
        <div class="dialog-body">
          <div class="field">
            <span class="field-label">{{ t('settings.migrate.newDir') }}</span>
            <div class="input mono" style="word-break: break-all">{{ migrateTarget }}</div>
          </div>
          <div class="field">
            <span class="field-label">{{ t('settings.migrate.dataToMove') }}</span>
            <div class="field-hint">
              {{ t('settings.migrate.sizeNote', { size: formatBytes(storageInfo?.usage?.total || 0) }) }}<template v-if="migrateTargetFree != null">{{ t('settings.migrate.freeNote', { size: formatBytes(migrateTargetFree) }) }}</template>
            </div>
          </div>
          <label class="field" style="display:flex; align-items:center; gap:8px; cursor:pointer">
            <input v-model="migrateFiles" type="checkbox" :disabled="migrating" />
            <span class="field-label" style="margin:0">{{ t('settings.migrate.moveFiles') }}</span>
          </label>
          <p v-if="!migrateFiles" class="field-hint migrate-warn">{{ t('settings.migrate.emptyWarn') }}</p>
          <p class="field-hint">{{ t('settings.migrate.note') }}</p>
        </div>
        <div class="dialog-foot">
          <button type="button" class="btn" :disabled="migrating" @click="migrateDialog = false">{{ t('common.cancel') }}</button>
          <button type="submit" class="btn btn-primary" :disabled="migrating">
            <Loader2 v-if="migrating" :size="12" class="animate-spin" />
            {{ t('settings.migrate.start') }}
          </button>
        </div>
      </form>
    </div>
    <ConfirmDialog
      :open="!!styleToDelete"
      :title="t('settings.styleDelete.title')"
      :message="t('settings.styleDelete.message', { name: styleToDelete?.name })"
      :loading="deletingStyle"
      @confirm="confirmDelStyle"
      @cancel="styleToDelete = null"
    />
    <ConfirmDialog
      :open="!!skillToDelete"
      :title="t('settings.skillDelete.title')"
      :message="t('settings.skillDelete.message', { id: skillToDelete })"
      :loading="deletingSkill"
      @confirm="confirmDelSkill"
      @cancel="skillToDelete = null"
    />
  </div>
</template>

<script setup>
import { Plus, Pencil, Trash2, FileText, ChevronDown, Check, Loader2, Bot, Cpu, Sparkles, Palette, ExternalLink, Star, HardDrive, Database, RefreshCw, Download, Languages, SunMoon, X } from 'lucide-vue-next'
import BaseSelect from '~/components/BaseSelect.vue'
import StorageGcCard from '~/components/StorageGcCard.vue'
import MediaRelayCard from '~/components/MediaRelayCard.vue'
import { toast } from 'vue-sonner'
import { toastError } from '~/composables/useToast'
import { useI18n } from 'vue-i18n'
import { aiConfigAPI, promptAPI, skillsAPI, storageAPI, stylePresetAPI, settingsAPI, serverUpdateAPI } from '~/composables/useApi'
import { useDesktopBridge } from '~/composables/useDesktopBridge'
import { useMigrateState } from '~/composables/useMigrateState'
import { useTheme } from '~/composables/useTheme'
import { providerIconUrl } from '~/composables/useProviderIcon'
import { useFiremuxPricing } from '~/composables/useFiremuxPricing'
import { startTour, autoTour } from '~/composables/useTour'
import { confirmUnifiedLanguage } from '~/composables/useUnifiedLanguage'

const { t, locale } = useI18n()
const { ensureFiremuxPricing, isFiremuxConfig, formatFiremuxUnitBadge } = useFiremuxPricing()

const showBrandImage = ref(true)
const tab = ref('ai')
const baseTabs = computed(() => [
  { id: 'ai', label: t('settings.tabs.ai'), icon: Cpu },
  { id: 'general', label: t('settings.tabs.general'), icon: Languages },
  { id: 'styles', label: t('settings.tabs.styles'), icon: Palette },
  { id: 'agents', label: t('settings.tabs.agents'), icon: Bot },
  { id: 'storage', label: t('settings.tabs.storage'), icon: HardDrive },
  { id: 'about', label: t('settings.tabs.about'), icon: RefreshCw },
])

// ===== AI Service Configs =====
const cfgs = ref([])
const cfgDialog = ref(false)
const cfgEditId = ref(null)
const cfgTesting = ref(false)
const cfgTestResult = ref(null)
const huobaoApiKey = ref('')
const huobaoSaving = ref(false)
// 火宝节点选择：默认跟随界面语言（中文→国内 .cn，其他→国外 .com），加载已有配置时自动对齐当前节点；用户手动切换后生效
const huobaoRegion = ref(locale.value?.startsWith('zh') ? 'cn' : 'com')
const huobaoRegionTouched = ref(false)
function selectHuobaoRegion(region) {
  huobaoRegion.value = region
  huobaoRegionTouched.value = true
}
const huobaoSiteUrl = computed(() => `https://api.firemux.${huobaoRegion.value}`)
const cfgForm = reactive({ name: '', provider: '', api_key: '', base_url: '', models: [], service_type: 'text', priority: 0, temperature: '' })
// 模型标签编辑器：首位即默认模型；输入框支持回车添加、逗号/换行批量粘贴
const modelInput = ref('')
function addModel() {
  const names = modelInput.value.split(/[,，\n]/).map(s => s.trim()).filter(Boolean)
  for (const n of names) if (!cfgForm.models.includes(n)) cfgForm.models.push(n)
  modelInput.value = ''
}
function onModelPaste(e) {
  const text = e.clipboardData?.getData('text') || ''
  if (!/[,，\n]/.test(text)) return // 单模型走默认粘贴
  e.preventDefault()
  for (const n of text.split(/[,，\n]/).map(s => s.trim()).filter(Boolean)) {
    if (!cfgForm.models.includes(n)) cfgForm.models.push(n)
  }
}
function removeModel(i) { cfgForm.models.splice(i, 1) }
function pinModelTop(i) {
  if (i <= 0) return
  const [m] = cfgForm.models.splice(i, 1)
  cfgForm.models.unshift(m)
}
// 服务类型 label/desc 渲染时求值（语言切换即时生效），type 为逻辑值
const serviceTypes = computed(() => [
  { type: 'text', label: t('common.serviceType.text') },
  { type: 'image', label: t('common.serviceType.image') },
  { type: 'video', label: t('common.serviceType.video') },
])
const providers = ['gemini', 'openai', 'anthropic', 'volcengine', 'minimax', 'aliyun', 'sandai', 'scenepond']
const providerSelectOptions = computed(() => providers.map(p => ({ label: p, value: p })))
const serviceMeta = computed(() => ({
  text: { label: t('common.serviceType.text'), desc: t('settings.ai.meta.text') },
  image: { label: t('common.serviceType.image'), desc: t('settings.ai.meta.image') },
  video: { label: t('common.serviceType.video'), desc: t('settings.ai.meta.video') },
}))
const providerPresets = {
  text: {
    openai: {
      label: 'OpenAI 官方',
      baseUrl: 'https://api.openai.com',
      models: ['deepseek-flash', 'gpt-6.3-astra', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-terra', 'deepseek-v4-pro', 'deepseek-v4-flash'],
    },
    gemini: {
      label: 'Gemini 官方',
      baseUrl: 'https://generativelanguage.googleapis.com',
      models: ['gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-4-argon', 'gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-3.1-pro-preview', 'gemini-3-flash-preview'],
    },
    anthropic: {
      label: 'Claude 官方',
      baseUrl: 'https://api.anthropic.com',
      models: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', 'claude-opus-5', 'claude-sonnet-5', 'claude-fable-5-1'],
    },
    scenepond: {
      label: 'Scenepond (多模型统一网关)',
      baseUrl: 'https://open.scenepond.ai',
      models: ['deepseek-flash', 'deepseek-v4-pro', 'gpt-6.1-sol', 'gpt-6-sol'],
    },
  },
  image: {
    openai: {
      label: 'OpenAI 官方',
      baseUrl: 'https://api.openai.com',
      models: ['gpt-image-2.5-flare', 'gpt-image-2.6-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2'],
    },
    gemini: {
      label: 'Gemini 官方',
      baseUrl: 'https://generativelanguage.googleapis.com',
      models: ['gemini-nano-banana-2.1', 'gemini-3-pro-image', 'gemini-3.1-flash-image', 'gemini-3.1-flash-lite-image', 'gemini-2.5-flash-image'],
    },
    volcengine: {
      label: 'Seedream 官方',
      baseUrl: 'https://ark.cn-beijing.volces.com',
      models: ['doubao-seedream-5-5-261028', 'doubao-seedream-5-0-pro-260628', 'doubao-seedream-5-0-flash-260915', 'doubao-seedream-5-0-260128'],
    },
    scenepond: {
      label: 'Scenepond (Seedream 5.5 / Nano Banana 3)',
      baseUrl: 'https://open.scenepond.ai',
      models: ['bytedance/seedream/v5.5/text-to-image', 'google/nano-banana-3/text-to-image', 'openai/gpt-image-2.6/flare/text-to-image'],
    },
  },
  video: {
    minimax: {
      label: 'MiniMax H3 官方',
      baseUrl: 'https://api.minimaxi.com',
      models: ['MiniMax-H3-Fire', 'MiniMax-H3', 'MiniMax-H3-Max'],
    },
    volcengine: {
      label: 'Seedance 2.5 / 2.0 官方',
      baseUrl: 'https://ark.cn-beijing.volces.com',
      models: ['doubao-seedance-2-5-flash-261115', 'doubao-seedance-2-5-260628', 'doubao-seedance-2-0-mini-260615', 'doubao-seedance-2-0-fast-260128', 'doubao-seedance-2-0-260128'],
    },
    aliyun: {
      label: '阿里云百炼 Wan 3.0 / HappyWan',
      baseUrl: 'https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com',
      models: ['wan3.0-video', 'wan3.0-video-prime', 'happywan', 'happywan-prime'],
    },
    sandai: {
      label: 'Sand.ai MAGI-2 官方',
      baseUrl: 'https://api.firemux.cn/sandai',
      models: ['magi-2'],
    },
    scenepond: {
      label: 'Scenepond (Seedance 2.5 / HappyWan 45s)',
      baseUrl: 'https://open.scenepond.ai',
      models: ['scenepond-js/seedance-2.5/text-to-video', 'alibaba/happywan-jh/text-to-video', 'bytedance/seedance-2.5/text-to-video', 'scenepond-js/seedance-2.5-flash/text-to-video'],
    },
  },
}
const huobaoQuickConfigs = computed(() => {
  const base = huobaoSiteUrl.value
  return [
    { service_type: 'text', provider: 'openai', name: '火宝文本服务 · OpenAI', base_url: base, model: ['deepseek-flash', 'gpt-6.3-astra', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-6-astra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-terra', 'deepseek-v4-pro', 'deepseek-v4-flash', 'kimi-k3.1-pro'], priority: 103 },
    { service_type: 'text', provider: 'gemini', name: '火宝文本服务 · Gemini', base_url: base, model: ['gemini-4-hydrogen', 'gemini-4-carbon', 'gemini-4-argon', 'gemini-3.8-flash', 'gemini-3.5-flash', 'gemini-3.1-pro-preview', 'gemini-3-flash-preview'], priority: 102 },
    { service_type: 'text', provider: 'anthropic', name: '火宝文本服务 · Claude', base_url: base, model: ['claude-sonnet-5-5', 'claude-opus-5-5', 'claude-haiku-5-5', 'claude-opus-5', 'claude-sonnet-5', 'claude-fable-5-1'], priority: 101 },
    { service_type: 'image', provider: 'openai', name: '火宝图片服务 · OpenAI', base_url: base, model: ['gpt-image-2.5-flare', 'gpt-image-2.6-sunburst', 'gpt-image-2.6-flare', 'gpt-image-2.5-sunburst', 'gpt-image-2'], priority: 100 },
    { service_type: 'image', provider: 'gemini', name: '火宝图片服务 · Gemini', base_url: base, model: ['gemini-nano-banana-2.1', 'gemini-3-pro-image', 'gemini-3.1-flash-image', 'gemini-3.1-flash-lite-image', 'gemini-2.5-flash-image'], priority: 99 },
    { service_type: 'image', provider: 'volcengine', name: '火宝图片服务 · Seedream', base_url: `${base}/volcengine`, model: ['doubao-seedream-5-5-261028', 'doubao-seedream-5-0-pro-260628', 'doubao-seedream-5-0-flash-260915', 'doubao-seedream-5-0-260128'], priority: 98 },
    { service_type: 'video', provider: 'minimax', name: '火宝视频服务 · MiniMax', base_url: `${base}/minimax`, model: ['MiniMax-H3-Fire', 'MiniMax-H3', 'MiniMax-H3-Max'], priority: 99 },
    { service_type: 'video', provider: 'volcengine', name: '火宝视频服务 · Seedance', base_url: `${base}/volcengine`, model: ['doubao-seedance-2-5-flash-261115', 'doubao-seedance-2-5-260628', 'doubao-seedance-2-0-mini-260615', 'doubao-seedance-2-0-fast-260128', 'doubao-seedance-2-0-260128'], priority: 98 },
    { service_type: 'video', provider: 'aliyun', name: '火宝视频服务 · Wan 3.0 / HappyWan', base_url: `${base}/qwen`, model: ['wan3.0-video', 'wan3.0-video-prime', 'happywan', 'happywan-prime'], priority: 97 },
    { service_type: 'video', provider: 'sandai', name: '火宝视频服务 · MAGI-2', base_url: `${base}/sandai`, model: ['magi-2'], priority: 96 },
  ]
})
const existingFiremuxDonor = computed(() =>
  cfgs.value.find(c => isFiremuxConfig(c) && (c.has_api_key || c.api_key)) || null
)
const showQuickCatalog = ref(false)
const quickTotalModels = computed(() =>
  huobaoQuickConfigs.value.reduce((sum, q) => sum + (q.model?.length || 0), 0)
)
const aiTypeFilter = ref('all')
const visibleServiceTypes = computed(() =>
  aiTypeFilter.value === 'all'
    ? serviceTypes.value
    : serviceTypes.value.filter(st => st.type === aiTypeFilter.value)
)
const MODEL_FOLD_LIMIT = 5
const expandedCfgModels = reactive({})
function toggleExpandModels(id) {
  expandedCfgModels[id] = !expandedCfgModels[id]
}
function visibleModelsOf(c) {
  const list = Array.isArray(c?.model) ? c.model : []
  if (expandedCfgModels[c.id] || list.length <= MODEL_FOLD_LIMIT) return list
  return list.slice(0, MODEL_FOLD_LIMIT)
}
function visibleModelItemsOf(c) {
  const firemux = isFiremuxConfig(c)
  return visibleModelsOf(c).map(name => ({
    name,
    badge: firemux ? formatFiremuxUnitBadge(name) : '',
  }))
}

const cfgsByType = computed(() => {
  const grouped = { text: [], image: [], video: [] }
  for (const c of cfgs.value) {
    if (grouped[c.service_type]) grouped[c.service_type].push(c)
  }
  return grouped
})
const activeCountByType = computed(() => ({
  text: cfgsByType.value.text.filter(c => c.is_active).length,
  image: cfgsByType.value.image.filter(c => c.is_active).length,
  video: cfgsByType.value.video.filter(c => c.is_active).length,
}))
const defaultModelByType = computed(() => {
  const out = { text: null, image: null, video: null }
  for (const type of ['text', 'image', 'video']) {
    let top = null
    for (const c of cfgsByType.value[type]) {
      if (!c.is_active) continue
      if (!top || (c.priority || 0) > (top.priority || 0)) top = c
    }
    const first = Array.isArray(top?.model) ? top.model[0] : null
    out[type] = first ? { configId: top.id, model: first } : null
  }
  return out
})

function byType(t) { return cfgsByType.value[t] || [] }
function countActive(t) { return activeCountByType.value[t] || 0 }
function fmtModel(m) { return Array.isArray(m) ? m.join(', ') : m || '—' }
function presetsByType(type) {
  const group = providerPresets[type] || {}
  return Object.entries(group).map(([provider, preset]) => ({ provider, ...preset }))
}
function applyProviderPreset(type, provider) {
  const preset = providerPresets[type]?.[provider]
  if (!preset) return
  cfgForm.provider = provider
  cfgForm.base_url = preset.baseUrl
  cfgForm.models = [...preset.models]
  // 配置名持久化进 DB：用 provider 英文 + 服务类型英文标识拼，不随界面语言漂移
  cfgForm.name = `${preset.label}-${type}`
}

async function loadCfgs() {
  try {
    cfgs.value = await aiConfigAPI.list()
    if (!huobaoRegionTouched.value && existingFiremuxDonor.value?.base_url) {
      const matched = existingFiremuxDonor.value.base_url.match(/^https?:\/\/api\.firemux\.(cn|com)/i)
      if (matched) huobaoRegion.value = matched[1].toLowerCase()
    }
    void ensureFiremuxPricing(existingFiremuxDonor.value?.base_url || huobaoSiteUrl.value)
  } catch (e) { toastError(e) }
}

// ===== 默认模型选择 =====
// 默认解析规则与工作台/后端一致：启用配置中优先级最高者的模型列表首位
function defaultModelOf(type) {
  return defaultModelByType.value[type] || null
}
function isDefaultModel(type, c, m) {
  const d = defaultModelByType.value[type]
  return !!d && d.configId === c.id && d.model === m
}
const defaultSaving = ref(false)
async function setDefaultModel(type, c, m) {
  if (defaultSaving.value || isDefaultModel(type, c, m)) return
  defaultSaving.value = true
  try {
    const models = [m, ...(Array.isArray(c.model) ? c.model : []).filter(x => x !== m)]
    const maxPriority = Math.max(0, ...byType(type).map(x => x.priority || 0))
    const payload = { model: models }
    if ((c.priority || 0) < maxPriority) payload.priority = maxPriority + 1
    if (!c.is_active) payload.is_active = true // 停用配置无法成为默认,选择即启用
    await aiConfigAPI.update(c.id, payload)
    toast.success(t('settings.ai.defaultModelSwitched', { type: serviceMeta.value[type].label, model: m }))
    await loadCfgs()
  } catch (e) {
    toastError(e)
  } finally {
    defaultSaving.value = false
  }
}
const togglingCfgIds = reactive({})
const deletingCfgIds = reactive({})
async function toggleCfg(c) {
  if (togglingCfgIds[c.id]) return
  const prev = c.is_active
  const next = !prev
  togglingCfgIds[c.id] = true
  c.is_active = next
  try {
    await aiConfigAPI.update(c.id, { is_active: next })
  } catch (e) {
    c.is_active = prev
    toastError(e)
  } finally {
    delete togglingCfgIds[c.id]
  }
}
async function delCfg(id) {
  if (deletingCfgIds[id]) return
  const idx = cfgs.value.findIndex(c => c.id === id)
  if (idx < 0) return
  const removed = cfgs.value[idx]
  deletingCfgIds[id] = true
  // 乐观移除：立即更新列表，避免删除时串行等待 DELETE + 全量 GET 重建整个模型列表
  cfgs.value = cfgs.value.filter(c => c.id !== id)
  delete expandedCfgModels[id]
  try {
    await aiConfigAPI.del(id)
    toast.success(t('index.deleted'))
  } catch (e) {
    const restored = [...cfgs.value]
    restored.splice(Math.min(idx, restored.length), 0, removed)
    cfgs.value = restored
    toastError(e)
  } finally {
    delete deletingCfgIds[id]
  }
}
async function applyHuobaoQuickConfig() {
  const apiKey = huobaoApiKey.value.trim()
  const donor = existingFiremuxDonor.value
  if (!apiKey && !donor) { toast.warning(t('settings.ai.apiKeyRequired')); return }
  huobaoSaving.value = true
  try {
    // 始终以当前选中的国内(.cn)/国际(.com)节点为准（未手动切换时 loadCfgs 已自动对齐现有节点），
    // 允许用户不重填 Key 也能把旧的 .com / .site / chatfire.site 配置一键切回国内 .cn 节点
    const activeBase = huobaoSiteUrl.value
    for (const preset of huobaoQuickConfigs.value) {
      const targetBase = preset.base_url.replace(/^https?:\/\/api\.(?:firemux\.(?:cn|com|site)|chatfire\.site)/i, activeBase)
      const existing = cfgs.value.find(c =>
        c.name === preset.name
        || (c.service_type === preset.service_type && c.provider === preset.provider && isFiremuxConfig(c))
      )
      if (existing) {
        const mergedModels = [...new Set([...preset.model, ...(Array.isArray(existing.model) ? existing.model : [])])]
        const payload = {
          ...preset,
          base_url: targetBase,
          model: mergedModels,
          ...(apiKey ? { api_key: apiKey } : {}),
        }
        await aiConfigAPI.update(existing.id, payload)
      } else {
        const payload = {
          ...preset,
          base_url: targetBase,
          ...(apiKey ? { api_key: apiKey } : { reuse_key_from_config_id: donor?.id }),
        }
        await aiConfigAPI.create(payload)
      }
    }
    toast.success(t('settings.ai.quickApplied'))
    huobaoApiKey.value = ''
    await loadCfgs()
  } catch (e) {
    toastError(e)
  } finally {
    huobaoSaving.value = false
  }
}
function startAddCfg(t) {
  cfgEditId.value = null
  cfgTestResult.value = null
  Object.assign(cfgForm, { name: '', provider: '', api_key: '', api_key_masked: '', base_url: '', models: [], service_type: t, priority: 0, temperature: '' })
  const firstPreset = presetsByType(t)[0]
  if (firstPreset) applyProviderPreset(t, firstPreset.provider)
  cfgDialog.value = true
}
function startEditCfg(c) {
  cfgEditId.value = c.id
  cfgTestResult.value = null
  Object.assign(cfgForm, {
    name: c.name || '',
    provider: c.provider,
    api_key: '',
    api_key_masked: c.api_key_masked || '',
    base_url: c.base_url || '',
    models: Array.isArray(c.model) ? [...c.model] : String(c.model || '').split(',').map(s => s.trim()).filter(Boolean),
    service_type: c.service_type,
    priority: c.priority ?? 0,
    temperature: c.temperature ?? '',
  })
  cfgDialog.value = true
}
async function testCfgPayload(payload) {
  cfgTesting.value = true
  try {
    cfgTestResult.value = await aiConfigAPI.test(payload)
    if (cfgTestResult.value.reachable) toast.success(t('settings.cfg.reachable'))
    else toast.warning(t('settings.cfg.unreachable'))
  } catch (e) {
    toastError(e)
  } finally {
    cfgTesting.value = false
  }
}
async function testDraftCfg() {
  await testCfgPayload({
    id: cfgEditId.value || undefined,
    service_type: cfgForm.service_type,
    provider: cfgForm.provider,
    api_key: cfgForm.api_key,
    base_url: cfgForm.base_url,
    model: [...cfgForm.models],
  })
}
async function testExistingCfg(c) {
  startEditCfg(c)
  await testCfgPayload({
    id: c.id,
    service_type: c.service_type,
    provider: c.provider,
    api_key: c.api_key || '',
    base_url: c.base_url || '',
    model: Array.isArray(c.model) ? c.model : [],
  })
}
async function saveCfg() {
  if (!cfgForm.provider) { toast.warning(t('settings.cfg.providerRequired')); return }
  const models = [...cfgForm.models]
  const temperature = cfgForm.temperature === '' || cfgForm.temperature === null ? null : Number(cfgForm.temperature)
  if (temperature !== null && (!Number.isFinite(temperature) || temperature < 0 || temperature > 2)) {
    toast.warning(t('settings.cfg.tempInvalid')); return
  }
  try {
    if (cfgEditId.value) await aiConfigAPI.update(cfgEditId.value, { name: cfgForm.name, provider: cfgForm.provider, api_key: cfgForm.api_key, base_url: cfgForm.base_url, model: models, priority: cfgForm.priority, temperature })
    else await aiConfigAPI.create({ service_type: cfgForm.service_type, provider: cfgForm.provider, name: cfgForm.name || `${cfgForm.provider}-${cfgForm.service_type}`, api_key: cfgForm.api_key, base_url: cfgForm.base_url, model: models, priority: cfgForm.priority, temperature })
    cfgDialog.value = false; toast.success(t('common.saved')); loadCfgs()
  } catch (e) { toastError(e) }
}

// ===== Agent Configs =====
const agentCfgs = ref([])
const agentPane = ref('prompt')   // 右侧子 tab：prompt | skills
const agentSaving = ref(false)
const agentSaved = ref(null)
const agentForm = reactive({ system_prompt: '' })

const agentDefs = computed(() => [
  { type: 'script_rewriter', label: t('settings.agents.scriptRewriter'), icon: '📝' },
  { type: 'extractor', label: t('settings.agents.extractor'), icon: '🔍' },
  { type: 'storyboard_breaker', label: t('settings.agents.storyboardBreaker'), icon: '🎬' },
  { type: 'prompt_generator', label: t('settings.agents.promptGenerator'), icon: '🖼' },
])

function getAgentCfg(type) {
  return agentCfgs.value.find(a => a.agent_type === type)
}


async function loadAgents() {
  try { agentCfgs.value = await promptAPI.list() }
  catch (e) { toastError(e) }
}

async function loadAgentPrompt(type) {
  try {
    const cfg = await promptAPI.get(type, editLang.value)
    if (selectedAgent.value === type) {
      agentForm.system_prompt = cfg.system_prompt || ''
      agentPromptFallback.value = editLang.value !== 'zh' && !!cfg.is_default
    }
    agentSaved.value = null
  } catch (e) { toastError(e) }
}

async function resetAgentPrompt(type) {
  try {
    await promptAPI.reset(type, editLang.value)
    await loadAgents()
    const cfg = await promptAPI.get(type, editLang.value)
    agentForm.system_prompt = cfg.system_prompt || ''
    agentPromptFallback.value = editLang.value !== 'zh' && !!cfg.is_default
    toast.success(t('settings.agents.promptReset'))
  } catch (e) { toastError(e) }
}

async function saveAgentCfg(type) {
  agentSaving.value = true
  agentSaved.value = null
  try {
    await promptAPI.update(type, {
      name: agentDefs.value.find(a => a.type === type)?.label || type,
      system_prompt: agentForm.system_prompt,
    }, editLang.value)
    await loadAgents()
    agentPromptFallback.value = false
    agentSaved.value = type
    toast.success(t('settings.agents.saved', { agent: agentDefs.value.find(a => a.type === type)?.label }))
    setTimeout(() => { if (agentSaved.value === type) agentSaved.value = null }, 3000)
  } catch (e) {
    toastError(e)
  } finally {
    agentSaving.value = false
  }
}

// ===== Skills =====
const selectedAgent = ref('script_rewriter')
const allSkills = ref([])   // { id, name, description }[]
const editingSkill = ref(null)
const skillContent = ref('')
const skillSaving = ref(false)
const skillSaved = ref(null)
const addSkillDialog = ref(false)
const newSkillForm = reactive({ id: '', name: '', description: '' })

const selectedAgentType = computed(() => selectedAgent.value)
const selectedAgentLabel = computed(() => agentDefs.value.find(a => a.type === selectedAgent.value)?.label || '')
const selectedAgentIcon = computed(() => agentDefs.value.find(a => a.type === selectedAgent.value)?.icon || '')

// ===== 通用：AI 内容语言（全局设置，与界面语言相互独立） =====
const contentLanguage = ref('zh')
const contentLangOptions = [
  { value: 'zh', label: '中文', shortLabel: '中文' },
  { value: 'en', label: 'English', shortLabel: 'EN' },
  { value: 'ja', label: '日本語', shortLabel: '日本語' },
  { value: 'ko', label: '한국어', shortLabel: '한국어' },
]
// ===== Agent 配置：prompt/skill 编辑的语言版本（只读跟随内容语言） =====
const agentPromptFallback = ref(false)   // 当前语言无独立 prompt 文件，展示的是回退内容
const skillContentFallback = ref(false)  // 同上，skill 编辑器
const promptFileName = computed(() => `workspace/prompts/${selectedAgent.value}${editLang.value !== 'zh' ? `.${editLang.value}` : ''}.md`)
const skillFileName = computed(() => `SKILL${editLang.value !== 'zh' ? `.${editLang.value}` : ''}.md`)

// Agent 编辑语言 = 全局内容语言的只读镜像（改语言请到「通用」页）
const editLang = computed(() => contentLanguage.value)
const contentLangLabel = computed(() =>
  contentLangOptions.find(l => l.value === contentLanguage.value)?.label || contentLanguage.value)

// 内容语言变化时同步刷新 Agent 面板（提示词、Skill 列表与展开内容）
// 内容语言切换后整页刷新（setUnifiedLanguage），无需局部 watch 同步
// ===== 通用：外观主题（localStorage 持久化，即时生效） =====
const { themeMode, setThemeMode } = useTheme()
const themeOptions = computed(() => [
  { value: 'light', label: t('settings.general.appearanceLight') },
  { value: 'dark', label: t('settings.general.appearanceDark') },
  { value: 'system', label: t('settings.general.appearanceSystem') },
])

// ===== AI 改写屏蔽词：每行「词 => 替换词」，只写词表示无替换（让 AI 换种说法） =====
const bannedText = ref('')
const bannedSavedText = ref('')
const bannedSaving = ref(false)
function formatBanned(list) {
  return (list || []).map(w => w.replace ? `${w.word} => ${w.replace}` : w.word).join('\n')
}
const bannedParsed = computed(() => bannedText.value.split('\n')
  .map(line => line.trim())
  .filter(Boolean)
  .map(line => {
    const [word, replace = ''] = line.split(/\s*(?:=>|→|＝>)\s*/)
    return { word: (word || '').trim(), replace: replace.trim() }
  })
  .filter(w => w.word))
const bannedDirty = computed(() => bannedText.value.trim() !== bannedSavedText.value.trim())
async function loadBannedWords() {
  try {
    const r = await settingsAPI.bannedWords()
    bannedText.value = bannedSavedText.value = formatBanned(r?.words)
  } catch { /* 静默 */ }
}
async function saveBannedWords() {
  bannedSaving.value = true
  try {
    const r = await settingsAPI.setBannedWords(bannedParsed.value)
    bannedText.value = bannedSavedText.value = formatBanned(r?.words)
    toast.success(t('settings.banned.saved', { n: r?.words?.length || 0 }))
  } catch (e) {
    toastError(e)
  } finally {
    bannedSaving.value = false
  }
}

async function loadContentLanguage() {
  try {
    const lang = (await settingsAPI.contentLanguage())?.language || 'zh'
    contentLanguage.value = lang
  } catch { /* 保持默认 */ }
}
async function setContentLanguage(lang) {
  if (contentLanguage.value === lang) return
  // UI 语言 = AI 内容语言：确认弹窗 → 统一切换 → 刷新（顶栏 LocaleSwitcher 同一入口）
  await confirmUnifiedLanguage(lang)
}
onMounted(loadContentLanguage)
onMounted(loadBannedWords)

// agent type 用下划线（script_rewriter），skill 目录按 Mastra 规范用连字符（script-rewriter）
const skillDirOf = (type) => type.replace(/_/g, '-')
const skillBelongsTo = (skillId, type) => {
  const dir = skillDirOf(type)
  return skillId === dir || skillId.startsWith(dir + '/')
}

function agentSkillCount(type) {
  return allSkills.value.filter(s => skillBelongsTo(s.id, type)).length
}

const currentSkills = computed(() =>
  allSkills.value.filter(s => skillBelongsTo(s.id, selectedAgent.value))
)

async function loadAllSkills() {
  try { allSkills.value = await skillsAPI.list(editLang.value) }
  catch (e) { toastError(e) }
}

async function selectAgent(type) {
  if (selectedAgent.value !== type) {
    selectedAgent.value = type
    editingSkill.value = null
  }
  await loadAgentPrompt(type)
}

const creatingSkill = ref(false)
const SKILL_SEG_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/

const normalizedSkillSegment = computed(() => {
  const agentDir = skillDirOf(selectedAgent.value)
  let raw = String(newSkillForm.id || '').trim().replace(/^\/+|\/+$/g, '')
  if (raw.toLowerCase().startsWith(`${agentDir}/`)) {
    raw = raw.slice(agentDir.length + 1)
  }
  return raw
    .toLowerCase()
    .replace(/[\s_]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
})

const skillIdError = computed(() => {
  const raw = String(newSkillForm.id || '').trim()
  if (!raw) return ''
  const seg = normalizedSkillSegment.value
  if (!seg || !SKILL_SEG_RE.test(seg) || seg.includes('--')) {
    return locale.value.startsWith('zh')
      ? '仅支持小写英文字母、数字和连字符（例如 custom-rule，不能含中文或特殊符号）'
      : 'Use lowercase letters, numbers, and single hyphens only (e.g. custom-rule)'
  }
  const fullId = `${skillDirOf(selectedAgent.value)}/${seg}`
  if (allSkills.value.some(s => s.id === fullId)) {
    return locale.value.startsWith('zh') ? '该目录名的 Skill 已存在' : 'A skill with this ID already exists'
  }
  return ''
})

function startAddSkill() {
  newSkillForm.id = ''
  newSkillForm.name = ''
  newSkillForm.description = ''
  addSkillDialog.value = true
}

async function confirmAddSkill() {
  if (creatingSkill.value || !normalizedSkillSegment.value || skillIdError.value) return
  const skillId = `${skillDirOf(selectedAgent.value)}/${normalizedSkillSegment.value}`
  creatingSkill.value = true
  try {
    await skillsAPI.create({
      id: skillId,
      name: newSkillForm.name.trim(),
      description: newSkillForm.description.trim(),
    })
    addSkillDialog.value = false
    await loadAllSkills()
    toast.success(t('settings.skills.created'))
    await toggleSkillEdit(skillId)
  } catch (e) {
    toastError(e)
  } finally {
    creatingSkill.value = false
  }
}

const skillToDelete = ref(null)
const deletingSkill = ref(false)

async function confirmDelSkill() {
  const id = skillToDelete.value
  if (!id) return
  try {
    deletingSkill.value = true
    await skillsAPI.del(id)
    if (editingSkill.value === id) editingSkill.value = null
    await loadAllSkills()
    skillToDelete.value = null
    toast.success(t('index.deleted'))
  } catch (e) {
    toastError(e)
  } finally {
    deletingSkill.value = false
  }
}

async function toggleSkillEdit(id) {
  if (editingSkill.value === id) { editingSkill.value = null; return }
  try {
    const res = await skillsAPI.get(id, editLang.value)
    skillContent.value = res.content
    skillContentFallback.value = editLang.value !== 'zh' && !!res.is_default
    skillSaved.value = null
    editingSkill.value = id
  } catch (e) { toastError(e) }
}

async function saveSkill(id) {
  skillSaving.value = true
  skillSaved.value = null
  try {
    await skillsAPI.update(id, skillContent.value, editLang.value)
    await loadAllSkills()
    skillContentFallback.value = false
    skillSaved.value = id
    toast.success(t('common.saved'))
    setTimeout(() => { if (skillSaved.value === id) skillSaved.value = null }, 3000)
  } catch (e) {
    toastError(e)
  } finally {
    skillSaving.value = false
  }
}

// ===== Style Presets =====
const stylePresets = ref([])
const styleDialog = ref(false)
const styleEditId = ref(null)
const styleForm = reactive({ name: '', value: '', prompt: '', description: '', sort_order: 0 })

async function loadStylePresets() {
  try { stylePresets.value = await stylePresetAPI.list(true) } catch (e) { toastError(e) }
}

async function toggleStyle(p) {
  try {
    await stylePresetAPI.update(p.id, { is_active: !p.is_active })
    loadStylePresets()
  } catch (e) { toastError(e) }
}

const styleToDelete = ref(null)
const deletingStyle = ref(false)

async function confirmDelStyle() {
  const p = styleToDelete.value
  if (!p) return
  try {
    deletingStyle.value = true
    await stylePresetAPI.del(p.id)
    styleToDelete.value = null
    toast.success(t('index.deleted'))
    loadStylePresets()
  } catch (e) {
    toastError(e)
  } finally {
    deletingStyle.value = false
  }
}

function startAddStyle() {
  styleEditId.value = null
  Object.assign(styleForm, {
    name: '', value: '', prompt: '', description: '',
    sort_order: (stylePresets.value.at(-1)?.sort_order ?? 0) + 1,
  })
  styleDialog.value = true
}

function startEditStyle(p) {
  styleEditId.value = p.id
  Object.assign(styleForm, {
    name: p.name,
    value: p.value,
    prompt: p.prompt,
    description: p.description || '',
    sort_order: p.sort_order ?? 0,
  })
  styleDialog.value = true
}

async function saveStyle() {
  if (!styleForm.name?.trim() || !styleForm.prompt?.trim() || (!styleEditId.value && !styleForm.value?.trim())) {
    toast.warning(t('settings.styleDialog.required'))
    return
  }
  try {
    if (styleEditId.value) {
      await stylePresetAPI.update(styleEditId.value, {
        name: styleForm.name,
        prompt: styleForm.prompt,
        description: styleForm.description,
        sort_order: styleForm.sort_order,
      })
    } else {
      await stylePresetAPI.create({ ...styleForm })
    }
    styleDialog.value = false
    toast.success(t('common.saved'))
    loadStylePresets()
  } catch (e) { toastError(e) }
}

onMounted(() => { loadCfgs(); loadAgents(); loadAllSkills(); loadAgentPrompt(selectedAgent.value); loadStylePresets() })

// ===== 应用内引导（设置页）：快捷配置 + 手动模板两步 =====
const SETTINGS_TOUR = [
  { element: '.quick-card', titleKey: 'tour.settings.quick.title', descKey: 'tour.settings.quick.desc', popoverSide: 'bottom' },
  { element: '.nav-item:has(.lucide-cpu), .nav-item:nth-of-type(1)', titleKey: 'tour.settings.nav.title', descKey: 'tour.settings.nav.desc', popoverSide: 'bottom' },
]
onMounted(() => setTimeout(() => autoTour('settings', SETTINGS_TOUR, t), 800))
function replaySettingsTour() { startTour('settings', SETTINGS_TOUR, t) }

// ===== 存储位置 =====
const desktopBridge = useDesktopBridge()
const { begin: beginMigrate, update: updateMigrate, end: endMigrate } = useMigrateState()

const storageInfo = ref(null)
const migrateDialog = ref(false)
const migrateTarget = ref('')
const migrateTargetFree = ref(null)
const migrateFiles = ref(true)
const migrating = ref(false)

const isDesktopMode = computed(() => storageInfo.value?.mode === 'desktop' && !!desktopBridge)

let usagePollTimer = null

function stopUsagePoll() {
  if (usagePollTimer) { clearInterval(usagePollTimer); usagePollTimer = null }
}

async function loadStorage() {
  try {
    storageInfo.value = await storageAPI.info()
    // 占用为空或统计已过期时 2s 轮询至新鲜（后端 stale-while-revalidate）
    stopUsagePoll()
    if (storageInfo.value?.usageStale || !storageInfo.value?.usage) {
      usagePollTimer = setInterval(async () => {
        try {
          storageInfo.value = await storageAPI.info()
          if (storageInfo.value?.usage && !storageInfo.value?.usageStale) stopUsagePoll()
        } catch { /* 轮询错误静默 */ }
      }, 2000)
    }
  } catch (e) { toastError(e, { fallback: 'settings.storage.loadFailed' }) }
}

watch(tab, (active) => {
  if (active === 'storage') loadStorage()
  else stopUsagePoll()
})

async function pickTarget() {
  if (!desktopBridge) return
  const res = await desktopBridge.pickDirectory()
  if (res.canceled) return
  if (!res.ok || !res.path) { toastError(res.error, { fallback: 'settings.migrate.pickFailed' }); return }
  migrateTarget.value = res.path
  migrateTargetFree.value = res.freeBytes ?? null
  migrateFiles.value = true
  migrateDialog.value = true
}

async function startMigrate() {
  if (!desktopBridge || !migrateTarget.value) return
  migrating.value = true
  beginMigrate()
  try {
    await desktopBridge.startMigration({ targetDir: migrateTarget.value, migrateFiles: migrateFiles.value })
    // 成功的完成提示与页面刷新由全局进度订阅（app.vue）处理
  } catch (e) {
    endMigrate()
    toastError(e, { fallback: 'settings.migrate.failed' })
  } finally {
    migrating.value = false
    migrateDialog.value = false
    stopUsagePoll()
  }
}

function formatBytes(n) {
  if (!Number.isFinite(n)) return '—'
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(0)} MB`
  if (n >= 1024) return `${(n / 1024).toFixed(0)} KB`
  return `${n} B`
}

// ===== 应用内更新（桌面版走 Electron 桥；服务器/Docker 走后端 server-update 路由） =====
const updateState = ref(null)
const updateChecking = ref(false)
const updateDownloading = ref(false)
const updateProgress = ref(0)
const updateApplying = ref(false)
const serverUpdateMode = ref('manual') // 'watchtower' | 'manual'，仅服务器模式有意义

async function refreshUpdateState() {
  try {
    if (desktopBridge) {
      updateState.value = await desktopBridge.getUpdateState()
    } else {
      const s = await serverUpdateAPI.state()
      serverUpdateMode.value = s.updateMode || 'manual'
      updateState.value = s
    }
  } catch { /* 静默 */ }
}

async function checkUpdate() {
  updateChecking.value = true
  try {
    if (desktopBridge) {
      updateState.value = await desktopBridge.checkUpdate()
    } else {
      const s = await serverUpdateAPI.check()
      serverUpdateMode.value = s.updateMode || 'manual'
      updateState.value = s
    }
    if (updateState.value?.status === 'up-to-date') toast.success(t('settings.about.upToDate'))
  } catch (e) {
    toastError(e, { fallback: 'settings.about.checkFailedToast' })
    refreshUpdateState()
  } finally { updateChecking.value = false }
}

async function downloadUpdate() {
  if (!desktopBridge) return
  updateDownloading.value = true
  updateProgress.value = 0
  const unProgress = desktopBridge.onUpdateProgress((p) => { updateProgress.value = p })
  try {
    updateState.value = await desktopBridge.downloadUpdate()
    toast.success(t('settings.about.downloadDone'))
  } catch (e) {
    toastError(e, { fallback: 'settings.about.downloadFailed' })
    refreshUpdateState()
  } finally {
    unProgress()
    updateDownloading.value = false
  }
}

async function applyUpdate() {
  updateApplying.value = true
  try {
    if (desktopBridge) {
      await desktopBridge.applyUpdate()
      // 成功路径：应用退出并由更新后的版本接管，不会走到这里
    } else {
      await serverUpdateAPI.apply()
      // Watchtower 异步拉镜像重建容器，本进程随后被替换
      toast.success(t('settings.about.serverApplyStarted'), { duration: 8000 })
      updateApplying.value = false
    }
  } catch (e) {
    updateApplying.value = false
    toastError(e, { fallback: desktopBridge ? 'settings.about.installFailed' : 'settings.about.serverApplyFailed' })
    refreshUpdateState()  // 桌面端 apply 失败会把具体原因写进 updateState.error，刷新显示在错误行
  }
}

watch(tab, (t) => {
  if (t === 'about') refreshUpdateState()
  // 进入 Agent 页总是按当前内容语言重载（幂等）：兜住「先切语言、后进 Agent」的时序
  if (t === 'agents') {
    loadAgentPrompt(selectedAgent.value)
    loadAllSkills()
  }
})

onBeforeUnmount(stopUsagePoll)
</script>

<style scoped>
.banned-body { display: flex; flex-direction: column; gap: 10px; padding: 16px 22px 18px; }
.banned-textarea { width: 100%; min-height: 120px; font-family: var(--font-mono); font-size: 13px; line-height: 1.7; resize: vertical; }
.banned-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; }

.settings-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg-base);
}

.settings-layout {
  display: flex;
  flex-direction: row;
  flex: 1;
  min-height: 0;
  padding-top: 0;
}

.settings-nav {
  width: 216px;
  flex-shrink: 0;
  margin-bottom: 0;
  padding: 20px 12px;
  border-radius: 0;
  background: var(--bg-0);
  border: none;
  border-right: 1px solid var(--border);
  box-shadow: none;
  overflow-y: auto;
}
.nav-group {
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.nav-group-label {
  display: block;
  font-size: 11px;
  font-weight: 650;
  color: var(--text-3);
  padding: 4px 12px 6px;
}
.nav-item {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 36px;
  padding: 0 12px;
  font-size: 13px;
  font-weight: 550;
  border: none;
  border-radius: var(--radius);
  background: transparent;
  color: var(--text-2);
  cursor: pointer;
  white-space: nowrap;
  width: 100%;
  text-align: left;
  transition: all 0.15s var(--ease-out);
}
.nav-item:hover { background: var(--bg-hover); color: var(--text-0); }
.nav-item.active {
  background: var(--accent-bg);
  color: var(--accent-text);
  font-weight: 650;
  box-shadow: none;
}
:root[data-theme="dark"] .nav-item.active {
  background: var(--accent-bg);
}
.nav-item:focus-visible { outline: none; box-shadow: 0 0 0 2.5px var(--button-focus); }

.settings-content { flex: 1; min-width: 0; min-height: 0; overflow: hidden; }
.settings-scroll { height: 100%; overflow-y: auto; padding: 24px 32px 64px; animation: fadeUp 0.32s var(--ease-out); }
.settings-scroll > .card + .card { margin-top: 18px; }
.settings-scroll > * { width: 100%; }
.settings-head { margin-bottom: 22px; }
.settings-title { font-size: 24px; font-weight: 750; letter-spacing: -0.025em; color: var(--text-0); }
.settings-desc { font-size: 13.5px; color: var(--text-2); margin-top: 5px; }

/* Quick Setup Hero Card */
.quick-card {
  padding: 24px 26px;
  margin-bottom: 18px;
  border-radius: 24px;
  background:
    radial-gradient(100% 130% at 0% 0%, var(--accent-bg) 0%, transparent 60%),
    var(--surface-raised);
  box-shadow: var(--shadow-md);
}
.quick-card-head { display: flex; align-items: center; gap: 10px; margin-bottom: 12px; }
.setup-title { font-size: 15.5px; font-weight: 700; color: var(--text-0); }
.setup-desc { font-size: 13px; color: var(--text-2); margin-bottom: 14px; }
.huobao-site-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  color: var(--accent-text);
  text-decoration: none;
  font-size: 12.5px;
  font-weight: 600;
  white-space: nowrap;
}
.huobao-site-link:hover { text-decoration: underline; }
.huobao-quick-row {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto auto;
  gap: 10px;
  align-items: center;
}
.quick-catalog-toggle-row {
  margin-top: 12px;
  padding-top: 10px;
  border-top: 1px solid var(--border-subtle);
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}
.quick-catalog-summary {
  font-size: 12px;
  color: var(--text-3);
}
.quick-catalog-toggle {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 3px 10px;
  border-radius: var(--radius-pill);
  border: 1px solid var(--border-subtle);
  background: var(--bg-1);
  color: var(--text-2);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.15s;
}
.quick-catalog-toggle:hover { color: var(--text-0); border-color: var(--border-hover); }
.quick-catalog-toggle svg { transition: transform 0.18s; }
.quick-catalog-toggle svg.is-open { transform: rotate(180deg); }

.hqm-grid {
  margin-top: 12px;
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}
@media (max-width: 980px) {
  .hqm-grid { grid-template-columns: 1fr; }
}
.hqm-col {
  padding: 12px;
  border-radius: 14px;
  background: var(--bg-1);
  border: 1px solid var(--border-subtle);
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.hqm-col-title {
  font-size: 11.5px;
  font-weight: 700;
  color: var(--text-2);
  letter-spacing: 0.03em;
}
.hqm-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.hqm-provider {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  align-self: flex-start;
  padding: 2px 8px;
  border-radius: var(--radius-pill);
  background: var(--bg-2);
  color: var(--text-1);
  font-size: 10.5px;
  font-weight: 650;
  text-transform: uppercase;
}
.hqm-provider-icon { width: 12px; height: 12px; object-fit: contain; border-radius: 3px; }
.hqm-chip-list {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.hqm-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 3px 8px;
  border-radius: 7px;
  border: 1px solid var(--border-subtle);
  background: var(--bg-0);
  color: var(--text-2);
  font-size: 11px;
}
.hqm-chip.is-default {
  border-color: var(--accent-border);
  background: var(--accent-bg);
  color: var(--accent-text);
  font-weight: 650;
}
.hqm-chip-price {
  font-size: 10px;
  color: var(--text-3);
  padding-left: 6px;
  border-left: 1px solid var(--border-subtle);
}

.ai-filter-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.ai-toolbar-actions {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

/* Model Chips Editor */
.model-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
.model-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 5px 11px;
  border: 1px solid var(--border);
  border-radius: var(--radius-pill);
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--text-2);
  background: var(--bg-1);
  cursor: pointer;
  user-select: none;
  transition: all 0.16s;
}
.model-chip:hover { border-color: var(--accent-border); color: var(--text-0); }
.model-chip.is-default { color: var(--accent-text); font-weight: 600; border-color: var(--accent-border); background: var(--accent-bg); }
.model-chip em {
  font-style: normal;
  padding: 0 6px;
  border-radius: var(--radius-pill);
  font-size: 10px;
  font-weight: 650;
  color: var(--accent-text);
  background: var(--accent-bg);
}
.model-chip-x {
  display: inline-flex;
  align-items: center;
  padding: 2px;
  border: none;
  border-radius: 50%;
  background: transparent;
  color: var(--text-3);
  cursor: pointer;
}
.model-chip-x:hover { color: var(--error); background: var(--bg-3); }
.model-add-row { display: flex; gap: 8px; }
.model-add-row .input { flex: 1; }

/* Manual Provider Templates */
.setup-panel { padding: 20px 24px; margin-bottom: 18px; border-radius: 24px; }
.setup-panel-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  margin-bottom: 14px;
}
.setup-panel-head.compact { margin-bottom: 12px; }
.template-row { display: flex; flex-wrap: wrap; gap: 8px; }
.template-type-chip,
.preset-pill {
  min-height: 32px;
  padding: 0 14px;
  border: none;
  border-radius: var(--radius-pill);
  background: var(--bg-2);
  color: var(--text-1);
  font-size: 12px;
  font-weight: 550;
  line-height: 1;
  cursor: pointer;
  transition: all 0.18s var(--ease-out);
}
.template-type-chip:hover,
.preset-pill:hover {
  background: var(--accent-bg);
  color: var(--accent-text);
}

/* Segmented Pill Picker */
.lang-picker {
  display: inline-flex;
  gap: 2px;
  padding: 4px;
  border-radius: var(--radius-pill);
  background: var(--overlay-track);
}
.lang-option {
  min-height: 28px;
  padding: 0 14px;
  border: none;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  font-size: 12.5px;
  font-weight: 550;
  line-height: 1;
  cursor: pointer;
  transition: all 0.18s var(--ease-out);
  white-space: nowrap;
}
.lang-option:hover { color: var(--text-0); }
.lang-option.on {
  background: var(--seg-active-bg);
  color: var(--text-0);
  font-weight: 650;
  box-shadow: 0 2px 8px rgba(15, 23, 42, 0.08);
}

/* Service Groups */
.sections { display: flex; flex-direction: column; gap: 18px; }
.svc-group { overflow: hidden; border-radius: 24px; contain: layout style; }
.svc-group-head {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 16px 22px;
  border-bottom: 1px solid var(--border-subtle);
}
.svc-group-heading { min-width: 0; }
.svc-group-title { font-size: 14.5px; font-weight: 700; color: var(--text-0); }
.svc-group-sub { font-size: 12px; color: var(--text-2); margin-top: 2px; }
.config-row { display: flex; align-items: center; gap: 14px; padding: 14px 22px; }
.config-row + .config-row { border-top: 1px solid var(--border-subtle); }
.ai-config-row {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 16px 22px;
  transition: opacity 0.16s;
}
.ai-config-row.is-disabled { opacity: 0.6; }
.ai-config-row + .ai-config-row { border-top: 1px solid var(--border-subtle); }
.config-row-top {
  display: flex;
  align-items: center;
  gap: 12px;
}
.config-header-info {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.config-row-actions {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}
.tag-firemux {
  background: rgba(255, 176, 118, 0.14);
  color: #f59e0b;
  border: 1px solid rgba(255, 176, 118, 0.28);
}
.provider-badge {
  width: 36px;
  height: 36px;
  border-radius: 10px;
  flex-shrink: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-weight: 700;
  font-size: 14px;
  color: #ffffff;
  background: var(--accent);
}
.provider-badge[data-provider="openai"] { background: #10a37f; }
.provider-badge[data-provider="gemini"] { background: #4285f4; }
.provider-badge[data-provider="volcengine"] { background: #ff5c39; }
.provider-badge[data-provider="sandai"] { background: #3b82f6; }
.provider-badge.has-icon { background: var(--bg-2); border: 1px solid var(--border-subtle); }
.provider-badge-icon { width: 19px; height: 19px; object-fit: contain; }
.config-main { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 3px; }
.config-line { display: flex; align-items: center; gap: 7px; min-width: 0; flex-wrap: wrap; }
.config-name { font-size: 14px; font-weight: 650; color: var(--text-0); }
.config-sub { font-size: 11.5px; color: var(--text-3); }
.config-models {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  padding-left: 48px;
}
.cfg-model-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  background: var(--bg-1);
  color: var(--text-1);
  font-family: var(--font-mono);
  font-size: 11.5px;
  cursor: pointer;
  transition: all 0.15s;
}
.cfg-model-chip:hover {
  border-color: var(--accent-border);
  color: var(--accent-text);
  background: var(--accent-bg);
}
.cfg-model-chip.is-default {
  border-color: var(--accent-border);
  background: var(--accent-bg);
  color: var(--accent-text);
  font-weight: 650;
  cursor: default;
}
.cfg-model-star { fill: currentColor; flex-shrink: 0; }
.cfg-model-name { white-space: nowrap; }
.cfg-model-price {
  margin-left: 2px;
  padding-left: 6px;
  border-left: 1px solid var(--border-subtle);
  font-size: 10.5px;
  font-weight: 500;
  color: var(--text-3);
  white-space: nowrap;
}
.cfg-model-chip.is-default .cfg-model-price {
  color: var(--accent-text);
  border-left-color: var(--accent-border);
  opacity: 0.85;
}
.cfg-model-more {
  height: 28px;
  padding: 0 10px;
  border-radius: 8px;
  border: 1px dashed var(--border);
  background: transparent;
  color: var(--text-2);
  font-size: 11.5px;
  font-weight: 600;
  cursor: pointer;
  transition: all 0.15s;
}
.cfg-model-more:hover {
  color: var(--accent-text);
  border-color: var(--accent-border);
  background: var(--accent-bg);
}
.config-empty { font-size: 12.5px; color: var(--text-3); padding: 16px 22px; }
.config-switch { display: inline-flex; flex-shrink: 0; cursor: pointer; }
.btn-icon.btn-sm { width: 30px; min-width: 30px; height: 30px; min-height: 30px; }

/* Agent Studio */
.agent-card { overflow: hidden; border-radius: 24px; }
.agent-type-badge {
  width: 36px;
  height: 36px;
  border-radius: 12px;
  background: var(--accent-bg);
  color: var(--accent-text);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 15px;
  flex-shrink: 0;
}
.agent-card-body { padding: 18px 22px 20px; display: flex; flex-direction: column; gap: 14px; }
.agent-card-foot { display: flex; align-items: center; gap: 8px; padding-top: 4px; }

.agent-pane-tabs {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 12px 20px;
  border-bottom: 1px solid var(--border-subtle);
}
.agent-pane-tabs-wrap { padding: 0; margin-bottom: 16px; overflow: hidden; border-radius: 24px; }
.agent-pane-tabs-nav {
  display: inline-flex;
  padding: 4px;
  background: var(--overlay-track);
  border-radius: var(--radius-pill);
}
.agent-pane-tab {
  padding: 6px 18px;
  border: none;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-2);
  font: 600 12.5px var(--font-body);
  cursor: pointer;
  white-space: nowrap;
  transition: all 0.18s;
}
.agent-pane-tab:hover { color: var(--text-0); }
.agent-pane-tab.active { background: var(--seg-active-bg); color: var(--text-0); box-shadow: var(--shadow-xs); }

.agent-lang-follow { font-size: 11.5px; }
.agent-fallback-tag { margin-left: 6px; background: var(--bg-2); color: var(--text-3); font-size: 10.5px; }

.agent-prompt-input { min-height: max(320px, calc(100vh - 380px)); font-family: var(--font-mono); font-size: 13px; line-height: 1.75; resize: vertical; }
.skill-content-input { min-height: max(300px, calc(100vh - 440px)); font-family: var(--font-mono); font-size: 13px; line-height: 1.75; resize: vertical; }

/* Agents & Skills Split View */
.skills-layout {
  display: flex;
  height: 100%;
  max-width: 1200px;
  width: 100%;
  margin: 0 auto;
  gap: 20px;
  padding: 14px 36px 40px;
  overflow: hidden;
}
.skills-agent-list {
  width: 230px;
  flex-shrink: 0;
  border-radius: 24px;
  background: var(--island-bg);
  backdrop-filter: blur(20px);
  -webkit-backdrop-filter: blur(20px);
  border: 1px solid var(--island-border);
  box-shadow: var(--shadow-card);
  display: flex;
  flex-direction: column;
  gap: 4px;
  overflow-y: auto;
  padding: 14px 10px;
}
.skills-agent-title {
  font-size: 11px;
  font-weight: 650;
  color: var(--text-3);
  padding: 6px 12px 4px;
}
.skills-agent-item {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 9px 12px;
  font-size: 13px;
  font-weight: 550;
  cursor: pointer;
  border: none;
  border-radius: 14px;
  background: transparent;
  color: var(--text-2);
  transition: all 0.18s var(--ease-out);
  width: 100%;
  text-align: left;
}
.skills-agent-item:hover { background: var(--bg-hover); color: var(--text-0); }
.skills-agent-item.active {
  background: var(--bg-0);
  color: var(--text-0);
  font-weight: 650;
  box-shadow: var(--shadow-xs);
}
:root[data-theme="dark"] .skills-agent-item.active { background: var(--bg-2); }
.skills-agent-item .agent-type-badge { width: 26px; height: 26px; border-radius: 8px; font-size: 13px; }
.skills-agent-label { flex: 1; min-width: 0; }
.skill-count-badge {
  font-size: 10.5px;
  font-weight: 650;
  background: var(--overlay-track);
  color: var(--text-2);
  padding: 1px 7px;
  border-radius: var(--radius-pill);
}
.skills-agent-item.active .skill-count-badge { background: var(--accent-bg); color: var(--accent-text); }
.skills-main { flex: 1; min-width: 0; }
.skills-main.settings-scroll { padding: 4px 4px 40px; }
.skills-head { display: flex; align-items: flex-start; gap: 12px; }
.skills-head .settings-title { line-height: 28px; }
.skills-head-badge { width: 34px; height: 34px; font-size: 16px; }
.skills-head-copy { min-width: 0; }
.skills-empty { padding: 48px 24px; text-align: center; border-radius: 24px; }
.skills-empty-icon {
  width: 56px;
  height: 56px;
  border-radius: 50%;
  margin: 0 auto 12px;
  background: var(--accent-bg);
  color: var(--accent-text);
  display: flex;
  align-items: center;
  justify-content: center;
}
.skills-empty-title { font-size: 15px; font-weight: 650; color: var(--text-0); }
.skills-empty-desc { font-size: 12.5px; color: var(--text-2); margin-top: 4px; }

.skill-list { display: flex; flex-direction: column; gap: 12px; }
.skill-card { overflow: hidden; border-radius: 20px; }
.skill-card-head { display: flex; align-items: center; gap: 10px; padding: 14px 18px; cursor: pointer; transition: background 0.15s; }
.skill-card-head:hover { background: var(--bg-hover); }
.skill-card-body { padding: 16px 18px 18px; display: flex; flex-direction: column; gap: 12px; border-top: 1px solid var(--border-subtle); }
.skill-card-foot { display: flex; align-items: center; gap: 8px; }

/* Shared Fields & Dialogs */
.field { display: flex; flex-direction: column; gap: 6px; }
.field-label { font-size: 12.5px; font-weight: 600; color: var(--text-1); }
.field-hint { font-size: 11.5px; color: var(--text-3); margin-top: 2px; }
.required { color: var(--error); }
.field-row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }

.config-dialog { width: min(720px, calc(100vw - 40px)); }
.config-dialog-body { display: flex; flex-direction: column; gap: 14px; }
.skill-dialog { width: 448px; }
.skill-dialog-body { display: flex; flex-direction: column; gap: 12px; }
.skill-id-error { color: var(--error); }
.dialog-sub { margin-top: 4px; font-size: 12.5px; color: var(--text-2); }
.test-draft-btn { margin-right: auto; }
.preset-picker { display: flex; flex-wrap: wrap; gap: 8px; }
.test-result {
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-radius: 16px;
  padding: 12px 16px;
  background: var(--bg-1);
}
.test-result.ok { background: var(--success-bg); }
.test-result.bad { background: var(--error-bg); }
.test-result-head { display: flex; align-items: center; gap: 8px; font-size: 12.5px; color: var(--text-0); }
.test-result-url,
.test-result-preview { font-size: 11.5px; color: var(--text-2); word-break: break-all; }

.storage-breakdown { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 2px; }
.migrate-warn { color: var(--error); }
.update-bar {
  width: 220px;
  height: 6px;
  border-radius: 99px;
  background: var(--bg-3);
  overflow: hidden;
  margin-top: 6px;
}
.update-bar-fill {
  height: 100%;
  border-radius: 99px;
  background: var(--accent);
  transition: width 0.2s ease;
}

@media (max-width: 860px) {
  .settings-layout { padding-top: 74px; }
  .settings-scroll { padding: 14px 18px 44px; }
  .huobao-quick-row { grid-template-columns: 1fr; }
  .skills-layout { flex-direction: column; padding: 10px 18px 36px; overflow-y: auto; }
  .skills-agent-list { width: 100%; flex-direction: row; overflow-x: auto; padding: 8px; border-radius: 999px; }
  .skills-agent-title { display: none; }
  .skills-agent-item { width: auto; white-space: nowrap; border-radius: 999px; }
}
</style>
