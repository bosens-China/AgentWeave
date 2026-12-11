import { App, ConfigProvider, theme } from 'antd'
import zhCN from 'antd/locale/zh_CN'
import { useTheme } from './hooks/use-theme'
import { AppShell } from './app-shell'

export function RootApp() {
  const { mode, setMode, isDark } = useTheme()
  return (
    <ConfigProvider
      locale={zhCN}
      button={{ autoInsertSpace: false }}
      modal={{ styles: { header: { marginBottom: 16 } } }}
      theme={{
        algorithm: isDark ? theme.darkAlgorithm : theme.defaultAlgorithm,
        token: isDark
          ? {
              colorPrimary: '#f4f4f6',
              colorPrimaryHover: '#e4e4e7',
              colorPrimaryActive: '#d4d4d8',
              colorTextLightSolid: '#111214',
              colorPrimaryBg: '#262830',
              colorPrimaryBgHover: '#2e303a',
              colorPrimaryBorder: '#3a3d48',
              colorPrimaryBorderHover: '#4c505e',
              colorLink: '#f4f4f6',
              colorLinkHover: '#a1a5b0',
              colorBgLayout: '#111214',
              colorBgContainer: '#1b1c20',
              colorBgElevated: '#22242a',
              colorBorder: '#2c2e36',
              colorBorderSecondary: '#25272e',
              borderRadius: 10,
            }
          : {
              colorPrimary: '#18181b',
              colorPrimaryHover: '#27272a',
              colorPrimaryActive: '#09090b',
              colorPrimaryBg: '#f4f4f5',
              colorPrimaryBgHover: '#e4e4e7',
              colorPrimaryBorder: '#d4d4d8',
              colorPrimaryBorderHover: '#a1a1aa',
              colorLink: '#18181b',
              colorLinkHover: '#52525b',
              colorBgLayout: '#fafafa',
              colorBorderSecondary: '#ececef',
              borderRadius: 10,
            },
        components: {
          ...(isDark
            ? {
                Button: {
                  dangerColor: '#ffffff',
                },
              }
            : {}),
          Layout: {
            bodyBg: isDark ? '#111214' : '#fafafa',
            headerBg: isDark ? '#111214' : '#fafafa',
            siderBg: isDark ? '#16171a' : '#f5f5f7',
          },
          Segmented: isDark
            ? {
                trackBg: '#1b1c20',
                itemSelectedBg: '#2e313b',
                itemSelectedColor: '#ffffff',
                itemColor: '#a1a5b0',
                itemHoverColor: '#f4f4f6',
                itemHoverBg: 'rgba(255, 255, 255, 0.05)',
              }
            : {
                trackBg: '#f0f0f3',
                itemSelectedBg: '#ffffff',
                itemSelectedColor: '#18181b',
                itemColor: '#52525b',
              },
          Table: {
            headerBg: isDark ? '#1b1c20' : '#fafafa',
            rowHoverBg: isDark ? '#22242a' : '#fafafa',
            rowSelectedBg: isDark ? '#262830' : '#f4f4f5',
            rowSelectedHoverBg: isDark ? '#2d303a' : '#ededf0',
          },
        },
      }}
    >
      <App>
        <AppShell themeMode={mode} onThemeChange={setMode} />
      </App>
    </ConfigProvider>
  )
}
