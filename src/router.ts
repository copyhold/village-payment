import { createRouter, createRoute, createRootRoute } from '@tanstack/react-router'
import App from './App'
import { HomePage } from './pages/HomePage'
import { UserPage } from './pages/UserPage'
import { SellPage } from './pages/SellPage'
import { InvitePage } from './pages/InvitePage'
import { FamilyDashboardPage } from './pages/FamilyDashboardPage'
import { LinkDevicePage } from './pages/LinkDevicePage'

const rootRoute = createRootRoute({
  component: App,
})

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: HomePage,
})

const userRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/user',
  component: UserPage,
})

const sellRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/sell',
  component: SellPage,
})

const inviteRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/invite',
  component: InvitePage,
})

const dashboardRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/dashboard',
  component: FamilyDashboardPage,
})

const linkDeviceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/link-device',
  component: LinkDevicePage,
})

const routeTree = rootRoute.addChildren([indexRoute, userRoute, sellRoute, inviteRoute, dashboardRoute, linkDeviceRoute])

export const router = createRouter({ routeTree })

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router
  }
} 