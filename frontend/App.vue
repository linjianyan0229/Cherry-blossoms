<script setup>
import {
  computed,
  defineAsyncComponent,
  nextTick,
  onMounted,
  onUnmounted,
  reactive,
  ref,
  watch,
} from "vue";
import { ElMessage } from "element-plus";
import {
  ArrowRight,
  ChatDotRound,
  CircleCheck,
  Connection,
  Lock,
  Menu,
  Promotion,
  Refresh,
  Timer,
  User,
} from "@element-plus/icons-vue";
import AppSidebar from "./components/AppSidebar.vue";
import EventAvatar from "./components/EventAvatar.vue";
import EventMessageDetail from "./components/EventMessageDetail.vue";
import MessageFeed from "./components/MessageFeed.vue";
import ThemeSwitcher from "./components/ThemeSwitcher.vue";
import { parseWorkspaceHash, workspaceHash } from "./utils/navigation.js";
import { version as appVersion } from "../package.json";
import { eventPreviewSegments } from "./utils/event-media.js";
import { useDashboard } from "./composables/useDashboard.js";
import { canSendMessage, getAccountOnline, getGatewayPresentation } from "./utils/gateway.js";
import {
  errorMessage,
  eventActor,
  eventContext,
  eventKind,
  formatTime,
  relativeTime,
  sourceLabel,
} from "./utils/display.js";

const LogTerminal = defineAsyncComponent(() => import("./components/LogTerminal.vue"));
const BotSettings = defineAsyncComponent(() => import("./components/BotSettings.vue"));
const SystemUpdates = defineAsyncComponent(() => import("./components/SystemUpdates.vue"));

const dashboard = useDashboard();
const {
  authenticated,
  initializing,
  bot,
  events,
  logs,
  streamStatus,
  stateConfirmed,
  sessionError,
  lastUpdated,
} = dashboard;

let sessionEpoch = 0;
const sessionIsCurrent = (epoch) => authenticated.value && epoch === sessionEpoch;
const viewInfo = {
  overview: {
    title: "观测台",
    eyebrow: "OBSERVATORY",
    description: "机器人在线状态、实时消息与关键遥测一览。",
  },
  logs: {
    title: "运行日志",
    eyebrow: "TELEMETRY LOG",
    description: "实时检视适配器事件与接口响应原始流。",
  },
  settings: {
    title: "机器人设置",
    eyebrow: "STUDIO SETTINGS",
    description: "配置回复边界、AI 模型供应商与 NapCat 接入。",
  },
  updates: {
    title: "系统更新",
    eyebrow: "RELEASE CONTROL",
    description: "检测正式版本并安全调度 Docker 更新任务。",
  },
};

const initialRoute = parseWorkspaceHash(location.hash);
const activeView = ref(initialRoute.view);
const settingsTab = ref(initialRoute.settingsTab);
if (location.hash !== initialRoute.canonicalHash) history.replaceState(null, "", initialRoute.canonicalHash);

const currentView = computed(() => viewInfo[activeView.value]);
const menuOpen = ref(false);
const isMobile = ref(window.innerWidth < 761);
const clock = ref(Date.now());
let clockTimer;

const connected = computed(() => stateConfirmed.value && bot.value.status === "connected");
const apiAvailable = computed(() => stateConfirmed.value && Boolean(bot.value.api_available));
const accountOnline = computed(() => getAccountOnline(bot.value));
const gatewayStatus = computed(() => getGatewayPresentation(bot.value, stateConfirmed.value));
const canSend = computed(() => stateConfirmed.value && canSendMessage(bot.value));

const accountProfile = computed(() => {
  const profile = bot.value.account_profile;
  return profile && String(profile.user_id) === String(bot.value.self_id) ? profile : null;
});
const profileNickname = computed(() =>
  accountProfile.value?.nickname?.trim() || (connected.value ? "暂未获取昵称" : "尚未连接机器人"),
);
const profileAccount = computed(() =>
  accountProfile.value?.user_id || (connected.value ? bot.value.self_id : null) || "—",
);
const profileLevel = computed(() => {
  const level = accountProfile.value?.level;
  return Number.isSafeInteger(level) && level >= 0 ? `LV ${level}` : "未知";
});
const today = computed(() =>
  new Intl.DateTimeFormat("zh-CN", {
    month: "long",
    day: "numeric",
    weekday: "short",
  }).format(new Date(clock.value)),
);
const liveLabels = {
  connected: "实时流已连接",
  connecting: "连接中",
  reconnecting: "重连中",
  disconnected: "实时流未建立",
};

const metrics = computed(() => [
  {
    key: "gateway",
    label: "网关状态",
    value: gatewayStatus.value.value,
    note: gatewayStatus.value.note,
    icon: Connection,
    status: gatewayStatus.value.online,
    offline: gatewayStatus.value.offline,
  },
  {
    key: "events",
    label: "累计事件",
    value: String(bot.value.event_count || 0),
    unit: "条",
    note: "本次服务运行期间",
    icon: ChatDotRound,
  },
  {
    key: "heartbeat",
    label: "最近心跳",
    value: bot.value.last_heartbeat_at
      ? relativeTime(bot.value.last_heartbeat_at, clock.value)
      : "暂无心跳",
    note: bot.value.last_heartbeat_at
      ? formatTime(bot.value.last_heartbeat_at)
      : "收到心跳后更新",
    icon: Timer,
    small: true,
  },
  {
    key: "api",
    label: "消息发送",
    value: canSend.value ? "可发送" : "暂不可用",
    note: accountOnline.value === false
      ? "QQ 账号已离线"
      : apiAvailable.value
        ? accountOnline.value === true ? "API 通道已就绪" : "账号状态待确认"
        : connected.value
          ? "需 API / Universal"
          : "等待网关接入",
    icon: Promotion,
    small: true,
    status: canSend.value,
    offline: accountOnline.value === false,
  },
]);

const loginForm = reactive({ username: "", secret: "", remember: false });
const loginFormRef = ref();
const usernameInput = ref();
const loginBusy = ref(false);
const loginError = ref("");
const loginRules = {
  username: [{ required: true, message: "请输入管理员用户名", trigger: "submit" }],
  secret: [{ required: true, message: "请输入管理员密码", trigger: "submit" }],
};

const manualRefreshing = ref(false);
const selectedRecord = ref(null);
const selectedSegmentIndex = ref(null);
const detailOpen = ref(false);
const detailTitle = ref("消息预览");

function setView(key) {
  if (!Object.hasOwn(viewInfo, key)) return;
  activeView.value = key;
  menuOpen.value = false;
  history.replaceState(null, "", workspaceHash(activeView.value, settingsTab.value));
  window.scrollTo({ top: 0, behavior: "instant" });
}
function setSettingsTab(tab) {
  settingsTab.value = tab;
  if (activeView.value === "settings") history.replaceState(null, "", workspaceHash("settings", tab));
}
function showError(error) {
  if (error?.name !== "AbortError") ElMessage.error(errorMessage(error));
}
async function submitLogin() {
  if (loginBusy.value || !(await loginFormRef.value.validate().catch(() => false))) return;
  loginBusy.value = true;
  loginError.value = "";
  try {
    await dashboard.login(loginForm.username, loginForm.secret, loginForm.remember);
    ElMessage.success("欢迎回到樱花猫工作空间");
  } catch (error) {
    if (error.name !== "AbortError") loginError.value = error.message;
  } finally {
    loginForm.secret = "";
    loginBusy.value = false;
  }
}
async function signOut() {
  try {
    await dashboard.logout();
  } catch (error) {
    showError(error);
  }
}
async function refreshDashboard() {
  if (manualRefreshing.value) return;
  const epoch = sessionEpoch;
  manualRefreshing.value = true;
  try {
    await dashboard.refresh();
    if (apiAvailable.value) await dashboard.refreshProfile();
    if (!sessionIsCurrent(epoch)) return;
    ElMessage.success("状态已同步");
  } catch (error) {
    showError(error);
  } finally {
    manualRefreshing.value = false;
  }
}
function openPreview({ item, segmentIndex }) {
  const segment = eventPreviewSegments(item).find(entry => entry.index === segmentIndex);
  if (!segment) return;
  selectedRecord.value = item;
  selectedSegmentIndex.value = segment.index;
  detailTitle.value = `${segment.label}预览`;
  detailOpen.value = true;
}
function onResize() {
  isMobile.value = window.innerWidth < 761;
}
function onHashChange() {
  const route = parseWorkspaceHash(location.hash);
  activeView.value = route.view;
  settingsTab.value = route.settingsTab;
  menuOpen.value = false;
  if (location.hash !== route.canonicalHash) history.replaceState(null, "", route.canonicalHash);
  window.scrollTo({ top: 0, behavior: "instant" });
}

watch(
  [authenticated, apiAvailable, () => bot.value.self_id],
  ([signedIn, available]) => {
    if (signedIn && available) dashboard.refreshProfile().catch(() => {});
  },
);
watch(
  authenticated,
  async (value) => {
    sessionEpoch += 1;
    if (value) window.scrollTo({ top: 0, behavior: "instant" });
    if (!value) {
      detailOpen.value = false;
      selectedRecord.value = null;
      selectedSegmentIndex.value = null;
      menuOpen.value = false;
      loginForm.secret = "";
      await nextTick();
      usernameInput.value?.focus();
    }
  },
  { flush: "sync" },
);
onMounted(async () => {
  window.addEventListener("resize", onResize);
  window.addEventListener("hashchange", onHashChange);
  clockTimer = setInterval(() => { clock.value = Date.now(); }, 30_000);
  await dashboard.initialize();
  if (!authenticated.value) {
    await nextTick();
    usernameInput.value?.focus();
  }
});
onUnmounted(() => {
  clearInterval(clockTimer);
  window.removeEventListener("resize", onResize);
  window.removeEventListener("hashchange", onHashChange);
});
</script>

<template>
  <!-- Boot loader with orbital sakura mark -->
  <div v-if="initializing" class="boot-screen" role="status">
    <div class="boot-orbit" aria-hidden="true">
      <span class="boot-ring" />
      <span class="boot-emblem">
        <svg viewBox="0 0 32 32">
          <path d="M16 16C6 17 4 9 8 7c4-2 8 3 8 9Z" fill="currentColor" />
          <path d="M16 16C12 7 18 2 21 5c4 3 1 8-5 11Z" fill="currentColor" opacity=".82" />
          <path d="M16 16C23 8 30 13 27 18c-2 4-8 3-11-2Z" fill="currentColor" />
          <path d="M16 16C26 19 24 27 19 27c-5 0-6-6-3-11Z" fill="currentColor" opacity=".82" />
          <path d="M16 16C17 26 9 29 6 24c-2-4 3-8 10-8Z" fill="currentColor" />
        </svg>
      </span>
    </div>
    <p>正在唤醒樱花猫工作台…</p>
  </div>

  <!-- Editorial Zen-Gate Login Pavilion -->
  <div v-else-if="!authenticated" class="login-page">
    <div class="login-ambient" aria-hidden="true">
      <span class="ambient-petal petal-1" />
      <span class="ambient-petal petal-2" />
      <span class="ambient-petal petal-3" />
    </div>

    <header class="login-bar">
      <div class="login-brand">
        <span class="brand-symbol" aria-hidden="true">
          <svg viewBox="0 0 32 32">
            <path d="M16 16C6 17 4 9 8 7c4-2 8 3 8 9Z" fill="currentColor" />
            <path d="M16 16C12 7 18 2 21 5c4 3 1 8-5 11Z" fill="currentColor" opacity=".82" />
            <path d="M16 16C23 8 30 13 27 18c-2 4-8 3-11-2Z" fill="currentColor" />
            <path d="M16 16C26 19 24 27 19 27c-5 0-6-6-3-11Z" fill="currentColor" opacity=".82" />
            <path d="M16 16C17 26 9 29 6 24c-2-4 3-8 10-8Z" fill="currentColor" />
          </svg>
        </span>
        <span class="brand-copy">
          <strong>樱花<span>猫</span></strong>
          <small>ONEBOT 11 CONSOLE</small>
        </span>
      </div>
      <div class="login-theme-switcher"><ThemeSwitcher /></div>
    </header>

    <main class="login-stage">
      <div class="login-pavilion">
        <section class="login-showcase">
          <span class="showcase-tag">ONEBOT 11 · ATELIER</span>
          <h1>沉静精密的<br /><em>机器人观测台。</em></h1>
          <p class="login-description">
            连接 NapCat 反向 WebSocket，实时观测消息脉络、追踪协议日志，并由服务端统一守护你的回复边界与模型凭据。
          </p>

          <div class="login-conduit" aria-hidden="true">
            <div class="conduit-node">
              <span class="conduit-icon"><Connection /></span>
              <strong>NapCat 网关</strong>
              <small>反向 WS / HTTP</small>
            </div>
            <span class="conduit-track"><i /></span>
            <div class="conduit-node">
              <span class="conduit-icon"><ChatDotRound /></span>
              <strong>规则与消息</strong>
              <small>白名单与唤醒词</small>
            </div>
            <span class="conduit-track"><i /></span>
            <div class="conduit-node">
              <span class="conduit-icon"><Promotion /></span>
              <strong>AI 对话</strong>
              <small>多协议模型接入</small>
            </div>
          </div>

          <ul class="login-seals">
            <li><el-icon><CircleCheck /></el-icon>实时双向推送</li>
            <li><el-icon><CircleCheck /></el-icon>服务端规则校验</li>
            <li><el-icon><CircleCheck /></el-icon>0600 凭据隔离</li>
          </ul>
        </section>

        <section class="login-vault">
          <div class="login-card-heading">
            <span class="login-lock" aria-hidden="true"><el-icon><Lock /></el-icon></span>
            <div>
              <p class="login-card-kicker">ADMIN ACCESS</p>
              <h2>管理员登录</h2>
            </div>
          </div>

          <el-form
            ref="loginFormRef"
            :model="loginForm"
            :rules="loginRules"
            label-position="top"
            size="large"
            @submit.prevent="submitLogin"
          >
            <el-form-item label="管理员账号" prop="username">
              <el-input
                id="login-username"
                ref="usernameInput"
                v-model="loginForm.username"
                autocomplete="username"
                placeholder="请输入管理员用户名"
                :prefix-icon="User"
              />
            </el-form-item>
            <el-form-item label="管理员密码" prop="secret">
              <el-input
                id="login-password"
                v-model="loginForm.secret"
                type="password"
                show-password
                autocomplete="current-password"
                placeholder="请输入管理员密码"
                :prefix-icon="Lock"
              />
            </el-form-item>
            <el-checkbox v-model="loginForm.remember" class="login-remember" :disabled="loginBusy">
              保存 Token（30 天免登录）
            </el-checkbox>
            <el-alert
              v-if="loginError || sessionError"
              :title="loginError || sessionError"
              type="error"
              :closable="false"
              show-icon
              class="login-error"
            />
            <el-button
              id="login-button"
              class="login-submit"
              type="primary"
              native-type="submit"
              size="large"
              :loading="loginBusy"
            >
              <span>{{ loginBusy ? "正在验证凭据…" : "进入工作台" }}</span>
              <el-icon v-if="!loginBusy" class="submit-arrow"><ArrowRight /></el-icon>
            </el-button>
          </el-form>

          <p class="login-session">
            <el-icon><Lock /></el-icon>
            <span>{{ loginForm.remember ? "本次登录状态将安全保留 30 天，主动退出立即失效" : "未勾选时为 12 小时内存会话，服务重启后需重新登录" }}</span>
          </p>
        </section>
      </div>
    </main>

    <footer class="login-footer">
      <span>樱花猫 v{{ appVersion }}</span>
      <i aria-hidden="true" />
      <span>OneBot 11 控制台</span>
    </footer>
  </div>

  <!-- Authenticated Floating-Dock Workspace Shell -->
  <div
    v-else
    class="workspace-shell"
    :class="{ 'workspace-overview': activeView === 'overview', 'workspace-terminal': activeView === 'logs' }"
  >
    <!-- Desktop Floating Command Dock -->
    <header class="command-dock" aria-label="主导航栏">
      <div class="command-dock-inner">
        <AppSidebar
          mode="dock"
          :active-view="activeView"
          :connected="connected"
          :gateway-status="gatewayStatus"
          :self-id="bot.self_id || ''"
          @navigate="setView"
          @logout="signOut"
        >
          <template #actions>
            <div class="dock-utilities">
              <ThemeSwitcher />
              <el-tooltip content="刷新状态与资料" placement="bottom">
                <el-button
                  class="dock-icon-btn"
                  circle
                  :icon="Refresh"
                  :loading="manualRefreshing"
                  aria-label="刷新数据"
                  @click="refreshDashboard"
                />
              </el-tooltip>
            </div>
          </template>
        </AppSidebar>
      </div>
    </header>

    <!-- Mobile Compact Header -->
    <header class="mobile-header">
      <div class="mobile-header-leading">
        <el-button
          class="mobile-menu"
          text
          circle
          :icon="Menu"
          aria-label="打开导航"
          @click="menuOpen = true"
        />
        <span class="mobile-title">
          <strong>{{ currentView.title }}</strong>
          <small>樱花猫</small>
        </span>
      </div>
      <div class="mobile-header-actions">
        <ThemeSwitcher />
        <el-button
          class="dock-icon-btn"
          circle
          :icon="Refresh"
          :loading="manualRefreshing"
          aria-label="刷新数据"
          @click="refreshDashboard"
        />
      </div>
    </header>

    <!-- Mobile Navigation Drawer -->
    <el-drawer
      v-model="menuOpen"
      direction="ltr"
      :with-header="false"
      size="272px"
      class="navigation-drawer"
    >
      <AppSidebar
        mode="drawer"
        :active-view="activeView"
        :connected="connected"
        :gateway-status="gatewayStatus"
        :self-id="bot.self_id || ''"
        @navigate="setView"
        @logout="signOut"
      />
    </el-drawer>

    <main class="workspace-main">
      <div
        class="page-content"
        :class="{ 'overview-page': activeView === 'overview', 'terminal-page': activeView === 'logs' }"
      >
        <div class="page-masthead" :key="activeView">
          <div class="masthead-copy">
            <p class="eyebrow">{{ currentView.eyebrow }}</p>
            <div class="masthead-title-row">
              <h1>{{ currentView.title }}</h1>
              <span class="live-chip" :class="{ online: streamStatus === 'connected' }">
                <i class="status-pip" :class="{ online: streamStatus === 'connected' }" />
                {{ liveLabels[streamStatus] }}
              </span>
            </div>
            <p class="masthead-desc">{{ currentView.description }}</p>
          </div>
          <div class="masthead-meta">
            <span class="today-pill">{{ today }}</span>
            <button
              v-if="activeView === 'overview'"
              type="button"
              class="masthead-cta"
              @click="setSettingsTab('connection'); setView('settings')"
            >
              <el-icon><Connection /></el-icon>
              <span>接入配置</span>
              <el-icon class="cta-arrow"><ArrowRight /></el-icon>
            </button>
          </div>
        </div>

        <el-alert
          v-if="sessionError"
          :title="sessionError"
          type="warning"
          :closable="false"
          show-icon
          class="connection-alert"
        />

        <Transition name="view" mode="out-in">
          <!-- Asymmetric Bento Observatory Overview -->
          <section v-if="activeView === 'overview'" key="overview" class="overview-view">
            <aside class="observatory-rail" aria-label="机器人身份与运行指标">
              <article class="bot-identity-card">
                <div class="identity-top">
                  <div
                    class="identity-avatar-wrap"
                    :class="{ online: gatewayStatus.online, offline: gatewayStatus.offline }"
                  >
                    <el-avatar :size="58" :src="accountProfile?.avatar_url || ''" alt="机器人头像" class="bot-profile-avatar">
                      <el-icon><User /></el-icon>
                    </el-avatar>
                    <span
                      class="identity-beacon"
                      :class="{ online: gatewayStatus.online, offline: gatewayStatus.offline }"
                      aria-hidden="true"
                    />
                  </div>
                  <div class="identity-heading">
                    <span class="identity-eyebrow">ACTIVE BOT · ONEBOT 11</span>
                    <h2>{{ profileNickname }}</h2>
                    <div class="identity-badges">
                      <span class="identity-pill">QQ {{ profileAccount }}</span>
                      <span class="identity-pill is-level">{{ profileLevel }}</span>
                    </div>
                  </div>
                </div>
                <div
                  class="identity-status-bar"
                  :class="{ online: gatewayStatus.online, offline: gatewayStatus.offline }"
                >
                  <i
                    class="status-pip"
                    :class="{ online: gatewayStatus.online, offline: gatewayStatus.offline }"
                  />
                  <span>{{ gatewayStatus.label }}</span>
                </div>
              </article>

              <div class="telemetry-matrix" aria-label="运行概况">
                <article
                  v-for="(metric, index) in metrics"
                  :key="metric.key"
                  class="telemetry-tile"
                  :class="{ 'is-online': metric.status, 'is-offline': metric.offline }"
                  :style="{ '--stagger': index }"
                >
                  <div class="telemetry-head">
                    <span>{{ metric.label }}</span>
                    <el-icon class="telemetry-icon"><component :is="metric.icon" /></el-icon>
                  </div>
                  <div class="telemetry-value" :class="{ 'is-compact': metric.small }">
                    {{ metric.value }}<small v-if="metric.unit">{{ metric.unit }}</small>
                  </div>
                  <p class="telemetry-note">{{ metric.note }}</p>
                </article>
              </div>

              <nav class="studio-shortcuts" aria-label="快捷配置">
                <button type="button" class="shortcut-pill" @click="setSettingsTab('basic'); setView('settings')">
                  <span class="shortcut-badge"><el-icon><ChatDotRound /></el-icon></span>
                  <span class="shortcut-text">
                    <strong>回复规则与自动回复</strong>
                    <small>群聊唤醒词与私聊白名单</small>
                  </span>
                  <el-icon class="shortcut-arrow"><ArrowRight /></el-icon>
                </button>
                <button type="button" class="shortcut-pill" @click="setSettingsTab('providers'); setView('settings')">
                  <span class="shortcut-badge"><el-icon><Promotion /></el-icon></span>
                  <span class="shortcut-text">
                    <strong>AI 模型与供应商</strong>
                    <small>管理多协议模型与能力目录</small>
                  </span>
                  <el-icon class="shortcut-arrow"><ArrowRight /></el-icon>
                </button>
                <button type="button" class="shortcut-pill" @click="setSettingsTab('connection'); setView('settings')">
                  <span class="shortcut-badge"><el-icon><Connection /></el-icon></span>
                  <span class="shortcut-text">
                    <strong>NapCat 接入向导</strong>
                    <small>生成反向 WebSocket 条目</small>
                  </span>
                  <el-icon class="shortcut-arrow"><ArrowRight /></el-icon>
                </button>
              </nav>
            </aside>

            <div class="observatory-stage">
              <MessageFeed :items="events" :self-id="bot.self_id || ''" @preview="openPreview" />
            </div>
          </section>

          <section v-else-if="activeView === 'logs'" key="logs" class="logs-view">
            <LogTerminal :items="logs" :live-status="streamStatus" />
          </section>

          <section v-else-if="activeView === 'settings'" key="settings" class="settings-view">
            <BotSettings
              :load-settings="dashboard.loadSettings"
              :save-settings="dashboard.saveSettings"
              :load-provider-settings="dashboard.loadProviderSettings"
              :save-provider-settings="dashboard.saveProviderSettings"
              :fetch-provider-models="dashboard.fetchProviderModels"
              :initial-tab="settingsTab"
              :gateway-status="gatewayStatus"
              @tab-change="setSettingsTab"
            />
          </section>

          <section v-else-if="activeView === 'updates'" key="updates" class="updates-view">
            <SystemUpdates
              :load-version="dashboard.loadSystemVersion"
              :check-updates="dashboard.checkSystemUpdates"
              :save-settings="dashboard.saveUpdateSettings"
              :start-update="dashboard.requestSystemUpdate"
            />
          </section>
        </Transition>

        <footer class="page-footer">
          <span>樱花猫 v{{ appVersion }} · OneBot 11 工作空间</span>
          <span>{{ lastUpdated ? `同步于 ${formatTime(lastUpdated)}` : "等待状态同步" }} · 内存消息重启后清空</span>
        </footer>
      </div>
    </main>

    <!-- Media & Card Preview Drawer -->
    <el-drawer
      v-model="detailOpen"
      :title="detailTitle"
      :size="isMobile ? '100%' : '540px'"
      class="detail-drawer"
      destroy-on-close
    >
      <template v-if="selectedRecord">
        <div class="detail-labels">
          <el-tag :type="eventKind(selectedRecord).tagType" effect="light" round>
            {{ eventKind(selectedRecord).label }}
          </el-tag>
          <el-tag :type="selectedRecord.source === 'preview' ? 'warning' : 'info'" effect="light" round>
            {{ sourceLabel(selectedRecord.source) }}
          </el-tag>
        </div>
        <div class="detail-conversation">
          <EventAvatar :item="selectedRecord" :size="46" />
          <div>
            <strong>{{ eventActor(selectedRecord) }}</strong>
            <span>{{ eventContext(selectedRecord) }}</span>
          </div>
        </div>
        <EventMessageDetail
          :key="`${selectedRecord.id}:${selectedSegmentIndex}`"
          :item="selectedRecord"
          :segment-index="selectedSegmentIndex"
        />
        <el-descriptions :column="1" border class="detail-meta-list">
          <el-descriptions-item label="接收时间">
            {{ formatTime(selectedRecord.received_at, true) }}
          </el-descriptions-item>
          <el-descriptions-item label="发送者">
            {{ eventActor(selectedRecord) }}
          </el-descriptions-item>
          <el-descriptions-item label="会话">
            {{ eventContext(selectedRecord) }}
          </el-descriptions-item>
          <el-descriptions-item label="机器人账号">
            {{ selectedRecord.payload?.self_id || "—" }}
          </el-descriptions-item>
        </el-descriptions>
      </template>
    </el-drawer>
  </div>
</template>
