"use client";

import * as React from "react";
import {
  SiteHeader,
  type HeaderUser,
  type PublicFeatureFlags,
  type SearchSuggestion,
} from "./SiteHeader";
import { SiteFooter } from "./SiteFooter";
import { ForumShell, type ForumCategoryItem, type ForumQuickNavItem } from "./ForumShell";
import { PluginSlot, type PluginSlotRegistry } from "./PluginSlot";
import { MandatoryConsentModal } from "@/ui/legal";
import { CookieConsentBanner } from "@/ui/privacy";
import type { SiteBrandProps } from "@/ui/brand/SiteBrand";
import { resolveNavFeatures } from "./nav-model";

export interface AppFrameProps {
  brand: Pick<
    SiteBrandProps,
    "name" | "shortName" | "logoUrl" | "darkLogoUrl" | "iconUrl" | "brandVersion"
  > & {
    icp?: string | null;
    policeRecord?: string | null;
    config?: { features?: Partial<PublicFeatureFlags> };
    registrationAvailable?: boolean;
    aboutPublished?: boolean;
  };
  user?: HeaderUser | null;
  searchSuggestions?: ReadonlyArray<SearchSuggestion>;
  activePath?: string;
  slotRegistry?: PluginSlotRegistry;
  features?: PublicFeatureFlags;
  registrationAvailable?: boolean;
  children: React.ReactNode;
}

/**
 * 常规前台页面框架：顶栏 + header.after 槽位 + 主区 + 页脚。
 */
export function AppFrame({
  brand,
  user,
  searchSuggestions,
  activePath,
  slotRegistry,
  features,
  registrationAvailable,
  children,
}: AppFrameProps) {
  const resolvedFeatures = React.useMemo(
    () => resolveNavFeatures(features, brand.config?.features),
    [features, brand.config?.features],
  );
  const canRegister = registrationAvailable ?? brand.registrationAvailable ?? false;

  return (
    <div className="flex min-h-screen flex-col">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-[6px] focus:bg-[var(--accent)] focus:px-3 focus:py-2 focus:text-[14px] focus:text-[var(--on)]"
      >
        跳到主要内容
      </a>
      <SiteHeader
        brand={brand}
        user={user}
        searchSuggestions={searchSuggestions}
        activePath={activePath}
        features={resolvedFeatures}
        registrationAvailable={canRegister}
      />
      <PluginSlot name="header.after" registry={slotRegistry} />
      <MandatoryConsentModal isAuthenticated={Boolean(user)} />
      <div className="flex-1">{children}</div>
      <SiteFooter
        siteName={brand.name}
        icp={brand.icp}
        policeRecord={brand.policeRecord}
        slotRegistry={slotRegistry}
      />
      <CookieConsentBanner />
    </div>
  );
}

export interface ForumHomeFrameProps {
  brand: AppFrameProps["brand"];
  user?: HeaderUser | null;
  searchSuggestions?: ReadonlyArray<SearchSuggestion>;
  quickNav?: ReadonlyArray<ForumQuickNavItem>;
  categories: ReadonlyArray<ForumCategoryItem>;
  activeKey?: string;
  sidebar?: React.ReactNode;
  slotRegistry?: PluginSlotRegistry;
  features?: PublicFeatureFlags;
  registrationAvailable?: boolean;
  children: React.ReactNode;
}

/**
 * 首页专用组合壳：连接顶栏移动端抽屉按钮与 ForumShell 分区抽屉。
 */
export function ForumHomeFrame({
  brand,
  user,
  searchSuggestions,
  quickNav,
  categories,
  activeKey,
  sidebar,
  slotRegistry,
  features,
  registrationAvailable,
  children,
}: ForumHomeFrameProps) {
  const [drawerOpen, setDrawerOpen] = React.useState(false);
  const resolvedFeatures = React.useMemo(
    () => resolveNavFeatures(features, brand.config?.features),
    [features, brand.config?.features],
  );
  const canRegister = registrationAvailable ?? brand.registrationAvailable ?? false;

  return (
    <div className="flex min-h-screen flex-col">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:rounded-[6px] focus:bg-[var(--accent)] focus:px-3 focus:py-2 focus:text-[14px] focus:text-[var(--on)]"
      >
        跳到主要内容
      </a>
      <SiteHeader
        brand={brand}
        user={user}
        searchSuggestions={searchSuggestions}
        activePath="/"
        features={resolvedFeatures}
        registrationAvailable={canRegister}
        onOpenMobileNav={() => setDrawerOpen(true)}
      />
      <PluginSlot name="header.after" registry={slotRegistry} />
      <MandatoryConsentModal isAuthenticated={Boolean(user)} />
      <div className="flex-1">
        <ForumShell
          quickNav={quickNav}
          categories={categories}
          activeKey={activeKey}
          sidebar={sidebar}
          mobileDrawerOpen={drawerOpen}
          onMobileDrawerOpenChange={setDrawerOpen}
          slotRegistry={slotRegistry}
          features={resolvedFeatures}
        >
          {children}
        </ForumShell>
      </div>
      <SiteFooter
        siteName={brand.name}
        icp={brand.icp}
        policeRecord={brand.policeRecord}
        slotRegistry={slotRegistry}
      />
      <CookieConsentBanner />
    </div>
  );
}
