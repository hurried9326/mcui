import { useEffect, useMemo, useState, type MouseEvent, type ReactNode } from 'react';
import {
  Button,
  ConfigProvider,
  Drawer,
  Grid,
  Layout,
  Menu,
  Result,
  Spin,
  Tooltip,
  Typography,
} from 'antd';
import zhCN from 'antd/locale/zh_CN';
import {
  ApartmentOutlined,
  BranchesOutlined,
  ClusterOutlined,
  DashboardOutlined,
  LogoutOutlined,
  MenuFoldOutlined,
  MenuOutlined,
  MenuUnfoldOutlined,
  MoonOutlined,
  SafetyCertificateOutlined,
  SettingOutlined,
  SunOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import { useQueryClient } from '@tanstack/react-query';
import { Link, Navigate, Route, Routes, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { apiRequest, withBasePath, type NodeItem, type User } from './api';
import LoginView from './LoginView';
import OverviewPage from './OverviewPage';
import NodesPage from './NodesPage';
import InboundsPage from './InboundsPage';
import RoutingPage from './RoutingPage';
import ClientsPage from './ClientsPage';
import SettingsPage from './SettingsPage';
import CertificatesPage from './CertificatesPage';
import {
  applyThemeToDocument,
  buildAntdTheme,
  getSystemPrefersDark,
  loadThemeConfig,
  resolveIsDark,
  saveThemeConfig,
  type ThemeConfig,
} from './theme';

interface NavRouteMeta {
  key: string;
  path: string;
  label: string;
  subtitle: string;
  icon: ReactNode;
}

const NAV_ROUTES: NavRouteMeta[] = [
  {
    key: '/overview',
    path: '/overview',
    label: '概览监控',
    subtitle: '全网节点运行状态与实时流量分布',
    icon: <DashboardOutlined />,
  },
  {
    key: '/nodes',
    path: '/nodes',
    label: '节点与内核',
    subtitle: '零端口 Agent 接入与多代理内核生命周期',
    icon: <ClusterOutlined />,
  },
  {
    key: '/inbounds',
    path: '/inbounds',
    label: '入站管理',
    subtitle: '跨节点集中编排与实时配置下发',
    icon: <ApartmentOutlined />,
  },
  {
    key: '/routing',
    path: '/routing',
    label: '路由与出站',
    subtitle: '按节点和内核管理出站与分流规则',
    icon: <BranchesOutlined />,
  },
  {
    key: '/clients',
    path: '/clients',
    label: '客户端',
    subtitle: '一次定义账号、跨节点绑定与聚合订阅',
    icon: <TeamOutlined />,
  },
  {
    key: '/certificates',
    path: '/certificates',
    label: '证书管理',
    subtitle: 'ACME 集中申请、自动续期与节点证书下发',
    icon: <SafetyCertificateOutlined />,
  },
  {
    key: '/settings',
    path: '/settings',
    label: '系统设置',
    subtitle: '外观主题、管理员凭据与面板安全控制',
    icon: <SettingOutlined />,
  },
];

function safeRedirectTarget(raw: string | null): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) return '/overview';
  if (raw === '/' || raw.startsWith('/login')) return '/overview';
  return raw;
}

function LegacySingboxRouting() {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  params.set('core', 'sing-box');
  return <Navigate to={`/routing?${params.toString()}`} replace />;
}

function resolveNavKey(pathname: string): string {
  if (pathname === '/' || pathname.startsWith('/overview')) return '/overview';
  if (pathname.startsWith('/nodes')) return '/nodes';
  if (pathname.startsWith('/inbounds')) return '/inbounds';
  if (pathname.startsWith('/routing')) return '/routing';
  if (pathname.startsWith('/singbox-routing')) return '/routing';
  if (pathname.startsWith('/clients')) return '/clients';
  if (pathname.startsWith('/certificates')) return '/certificates';
  if (pathname.startsWith('/settings')) return '/settings';
  return '';
}

function isModifiedClick(event: MouseEvent): boolean {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0;
}

export default function App() {
  const qc = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const screens = Grid.useBreakpoint();
  const isMobile = screens.md === false;

  const [themeConfig, setThemeConfig] = useState<ThemeConfig>(() => loadThemeConfig());
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => getSystemPrefersDark());
  const isDark = resolveIsDark(themeConfig.mode, systemPrefersDark);
  const [siderCollapsed, setSiderCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [booting, setBooting] = useState(true);
  const [wsConnected, setWsConnected] = useState(false);
  const allowPasswordAutofill = location.pathname === '/login' || location.pathname === '/settings';

  const activeNavKey = resolveNavKey(location.pathname);
  const activeRouteMeta = useMemo(
    () => NAV_ROUTES.find((r) => r.key === activeNavKey),
    [activeNavKey],
  );

  useEffect(() => {
    const mq = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!mq) return;
    const onChange = (e: MediaQueryListEvent) => setSystemPrefersDark(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  useEffect(() => {
    applyThemeToDocument(themeConfig, isDark);
    saveThemeConfig(themeConfig, isDark);
  }, [themeConfig, isDark]);

  const toggleDarkMode = () => {
    setThemeConfig((prev) => ({ ...prev, mode: isDark ? 'light' : 'dark' }));
  };

  const antdTheme = useMemo(() => buildAntdTheme(themeConfig, isDark), [themeConfig, isDark]);

  useEffect(() => {
    if (!user) {
      document.title = '登录 · MCUI 控制面板';
      return;
    }
    document.title = activeRouteMeta ? `${activeRouteMeta.label} · MCUI` : 'MCUI 控制面板';
  }, [user, activeRouteMeta]);

  useEffect(() => {
    setMobileMenuOpen(false);
  }, [location.pathname, location.search]);

  useEffect(() => {
    if (allowPasswordAutofill) return;

    const selector = 'input, textarea, select';
    const markFields = (node: Node) => {
      if (!(node instanceof Element)) return;
      if (node.matches(selector)) node.setAttribute('data-bwignore', 'true');
      node.querySelectorAll(selector).forEach((field) => field.setAttribute('data-bwignore', 'true'));
    };

    markFields(document.body);
    const observer = new MutationObserver((mutations) => {
      mutations.forEach((mutation) => mutation.addedNodes.forEach(markFields));
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [allowPasswordAutofill]);

  useEffect(() => {
    apiRequest<User>('/api/auth/me')
      .then((u) => setUser(u))
      .catch(() => setUser(null))
      .finally(() => setBooting(false));

    const onUnauth = () => setUser(null);
    window.addEventListener('mcui:unauthorized', onUnauth);
    return () => window.removeEventListener('mcui:unauthorized', onUnauth);
  }, []);

  // Realtime WebSocket bridge for live node telemetry updates
  useEffect(() => {
    if (!user) {
      setWsConnected(false);
      return;
    }
    let closed = false;
    let ws: WebSocket | null = null;
    let retryTimer: number | undefined;

    const connect = () => {
      if (closed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${proto}//${window.location.host}${withBasePath('/api/ws')}`);
      ws.onopen = () => {
        if (!closed) setWsConnected(true);
      };
      ws.onmessage = (ev) => {
        try {
          const msg = JSON.parse(ev.data) as { type: string; data: NodeItem };
          if (msg.type.startsWith('node.') && msg.data?.id) {
            qc.setQueryData<NodeItem[]>(['nodes'], (prev) => {
              if (!prev) return prev;
              const idx = prev.findIndex((n) => n.id === msg.data.id);
              if (idx === -1) return [...prev, msg.data];
              const next = [...prev];
              next[idx] = msg.data;
              return next;
            });
            if (msg.type === 'node.online' || msg.type === 'node.offline') {
              qc.invalidateQueries({ queryKey: ['overview'] });
            }
          }
        } catch {
          // ignore non-json frames
        }
      };
      ws.onclose = () => {
        if (!closed) {
          setWsConnected(false);
          retryTimer = window.setTimeout(connect, 3000);
        }
      };
    };

    connect();
    return () => {
      closed = true;
      setWsConnected(false);
      if (retryTimer) window.clearTimeout(retryTimer);
      ws?.close();
    };
  }, [user, qc]);

  const handleLogout = async () => {
    await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});
    setUser(null);
    qc.clear();
    navigate('/login', { replace: true });
  };

  const menuItems = useMemo(
    () =>
      NAV_ROUTES.map((item) => ({
        key: item.key,
        icon: item.icon,
        label: (
          <Link
            to={item.path}
            onClick={(e) => {
              if (!isModifiedClick(e)) e.preventDefault();
            }}
          >
            {item.label}
          </Link>
        ),
      })),
    [],
  );

  const renderNavBrand = (collapsed: boolean) => (
    <Link
      to="/overview"
      style={{
        height: 58,
        display: 'flex',
        alignItems: 'center',
        justifyContent: collapsed ? 'center' : 'flex-start',
        gap: 10,
        padding: collapsed ? '0 12px' : '0 18px',
        borderBottom: '1px solid var(--mcui-border)',
        textDecoration: 'none',
        color: 'inherit',
      }}
    >
      <div
        style={{
          width: 30,
          height: 30,
          borderRadius: 8,
          background: 'var(--mcui-accent-gradient)',
          color: '#fff',
          fontWeight: 700,
          fontSize: 15,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexShrink: 0,
          boxShadow: '0 4px 12px -4px var(--mcui-accent-shadow)',
        }}
      >
        M
      </div>
      {!collapsed && (
        <div style={{ lineHeight: 1.15, overflow: 'hidden' }}>
          <Typography.Text strong style={{ fontSize: 15, letterSpacing: 0.3, display: 'block' }}>
            MCUI
          </Typography.Text>
          <Typography.Text type="secondary" style={{ fontSize: 11, display: 'block' }}>
            Multi-Core Panel
          </Typography.Text>
        </div>
      )}
    </Link>
  );

  const renderMenu = () => (
    <Menu
      className="mcui-nav-menu"
      mode="inline"
      selectedKeys={activeNavKey ? [activeNavKey] : []}
      onClick={({ key, domEvent }) => {
        if (isModifiedClick(domEvent as MouseEvent)) return;
        navigate(key);
        setMobileMenuOpen(false);
      }}
      style={{ borderInlineEnd: 'none', background: 'transparent', paddingTop: 10 }}
      items={menuItems}
    />
  );

  const loginRedirectTarget = safeRedirectTarget(searchParams.get('redirect'));
  const currentPathWithQuery = `${location.pathname}${location.search}`;
  const unauthLoginUrl =
    currentPathWithQuery && currentPathWithQuery !== '/' && !location.pathname.startsWith('/login')
      ? `/login?redirect=${encodeURIComponent(currentPathWithQuery)}`
      : '/login';

  return (
    <ConfigProvider
      locale={zhCN}
      input={{ autoComplete: 'off' }}
      textArea={{ autoComplete: 'off' }}
      select={{ autoComplete: 'off' }}
      theme={antdTheme}
    >
      {booting ? (
        <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <Spin size="large" />
        </div>
      ) : !user ? (
        <Routes>
          <Route
            path="/login"
            element={
              <LoginView
                isDark={isDark}
                onToggleTheme={toggleDarkMode}
                onSuccess={(u) => {
                  setUser(u);
                  navigate(loginRedirectTarget, { replace: true });
                }}
              />
            }
          />
          <Route path="*" element={<Navigate to={unauthLoginUrl} replace />} />
        </Routes>
      ) : (
        <Layout style={{ minHeight: '100vh', background: 'var(--mcui-bg)' }}>
          {!isMobile && (
            <Layout.Sider
              className="mcui-sider"
              width={220}
              collapsedWidth={68}
              collapsible
              trigger={null}
              collapsed={siderCollapsed}
            >
              {renderNavBrand(siderCollapsed)}
              {renderMenu()}
            </Layout.Sider>
          )}

          {isMobile && (
            <Drawer
              placement="left"
              size={240}
              open={mobileMenuOpen}
              onClose={() => setMobileMenuOpen(false)}
              styles={{ body: { padding: 0, background: 'var(--mcui-surface)' }, header: { display: 'none' } }}
            >
              {renderNavBrand(false)}
              {renderMenu()}
            </Drawer>
          )}

          <Layout style={{ background: 'var(--mcui-bg)', minWidth: 0 }}>
            <Layout.Header className="mcui-header">
              <div className="mcui-header-left">
                <Button
                  type="text"
                  style={{ flexShrink: 0 }}
                  icon={
                    isMobile ? (
                      <MenuOutlined />
                    ) : siderCollapsed ? (
                      <MenuUnfoldOutlined />
                    ) : (
                      <MenuFoldOutlined />
                    )
                  }
                  onClick={() => (isMobile ? setMobileMenuOpen(true) : setSiderCollapsed((c) => !c))}
                />
                <div className="mcui-header-title-wrap">
                  <Typography.Text strong className="mcui-header-title" style={{ fontSize: 14.5 }}>
                    {activeRouteMeta?.label ?? 'MCUI 控制面板'}
                  </Typography.Text>
                  {!isMobile && activeRouteMeta?.subtitle && (
                    <Typography.Text type="secondary" className="mcui-header-subtitle" style={{ fontSize: 12 }}>
                      {activeRouteMeta.subtitle}
                    </Typography.Text>
                  )}
                </div>
              </div>

              <div className="mcui-header-right">
                {!isMobile && (
                  <Tooltip title={wsConnected ? 'WebSocket 实时状态推送已连接' : '实时通道重连中'}>
                    <span className="mcui-status-pill">
                      <span className={`mcui-dot ${wsConnected ? 'mcui-dot-online' : 'mcui-dot-warn'}`} />
                      {wsConnected ? '实时同步' : '重连中'}
                    </span>
                  </Tooltip>
                )}
                <Tooltip title={isDark ? '切换浅色模式' : '切换深色模式'}>
                  <Button
                    type="text"
                    icon={isDark ? <SunOutlined /> : <MoonOutlined />}
                    onClick={toggleDarkMode}
                  />
                </Tooltip>
                <Typography.Text
                  strong
                  className="mcui-ellipsis"
                  style={{ fontSize: 13, maxWidth: isMobile ? 96 : 160 }}
                  title={user.username}
                >
                  {user.username}
                </Typography.Text>
                <Tooltip title="退出登录">
                  <Button type="text" icon={<LogoutOutlined />} onClick={handleLogout} />
                </Tooltip>
              </div>
            </Layout.Header>

            <Layout.Content className="mcui-content">
              <Routes>
                <Route path="/" element={<Navigate to="/overview" replace />} />
                <Route path="/login" element={<Navigate to={loginRedirectTarget} replace />} />
                <Route path="/overview" element={<OverviewPage />} />
                <Route path="/nodes" element={<NodesPage />} />
                <Route path="/nodes/:nodeId" element={<NodesPage />} />
                <Route path="/inbounds" element={<InboundsPage />} />
                <Route path="/routing" element={<RoutingPage />} />
                <Route path="/singbox-routing" element={<LegacySingboxRouting />} />
                <Route path="/clients" element={<ClientsPage />} />
                <Route path="/certificates" element={<CertificatesPage />} />
                <Route
                  path="/settings"
                  element={
                    <SettingsPage
                      user={user}
                      themeConfig={themeConfig}
                      onChangeTheme={setThemeConfig}
                      onUserUpdated={setUser}
                      onPasswordChanged={() => {
                        setUser(null);
                        qc.clear();
                        navigate('/login', { replace: true });
                      }}
                    />
                  }
                />
                <Route
                  path="*"
                  element={
                    <Result
                      status="404"
                      title="页面不存在"
                      subTitle={`未找到路径 ${location.pathname}，请返回控制面板概览页。`}
                      extra={
                        <Button type="primary" onClick={() => navigate('/overview')}>
                          返回概览
                        </Button>
                      }
                    />
                  }
                />
              </Routes>
            </Layout.Content>
          </Layout>
        </Layout>
      )}
    </ConfigProvider>
  );
}
