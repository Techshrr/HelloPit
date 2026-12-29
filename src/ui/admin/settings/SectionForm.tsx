"use client";

import * as React from "react";
import type {
  CommunitySection,
  FeaturesSection,
  GiveawaysSection,
  MailSection,
  ModerationSection,
  ModeratorsSection,
  OutboundSection,
  PrivacySection,
  RegistrationSection,
  SeedSection,
  SeoSection,
  SiteSection,
  TopicAuthorSection,
} from "@/contracts/settings";
import type { EditableSettingsSection } from "./section-meta";
import {
  CommunitySectionForm,
  FeaturesSectionForm,
  ModerationSectionForm,
  RegistrationSectionForm,
  SeedSectionForm,
  SiteSectionForm,
} from "./CoreSectionForms";
import {
  GiveawaysSectionForm,
  MailSectionForm,
  ModeratorsSectionForm,
  OutboundSectionForm,
  PrivacySectionForm,
  SeoSectionForm,
  TopicAuthorSectionForm,
} from "./PolicySectionForms";

export interface SectionFormProps {
  section: EditableSettingsSection;
  value: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
}

export function SectionForm({ section, value, onChange }: SectionFormProps) {
  switch (section) {
    case "site":
      return (
        <SiteSectionForm
          value={value as SiteSection}
          onChange={(next) => onChange(next as Record<string, unknown>)}
        />
      );
    case "registration":
      return (
        <RegistrationSectionForm
          value={value as RegistrationSection}
          onChange={(next) => onChange(next as Record<string, unknown>)}
        />
      );
    case "seed":
      return (
        <SeedSectionForm
          value={value as SeedSection}
          onChange={(next) => onChange(next as Record<string, unknown>)}
        />
      );
    case "features":
      return (
        <FeaturesSectionForm
          value={value as FeaturesSection}
          onChange={(next) => onChange(next as Record<string, unknown>)}
        />
      );
    case "community":
      return (
        <CommunitySectionForm
          value={value as CommunitySection}
          onChange={(next) => onChange(next as Record<string, unknown>)}
        />
      );
    case "moderation":
      return (
        <ModerationSectionForm
          value={value as ModerationSection}
          onChange={(next) => onChange(next as Record<string, unknown>)}
        />
      );
    case "seo":
      return (
        <SeoSectionForm
          value={value as SeoSection}
          onChange={(next) => onChange(next as Record<string, unknown>)}
        />
      );
    case "privacy":
      return (
        <PrivacySectionForm
          value={value as PrivacySection}
          onChange={(next) => onChange(next as Record<string, unknown>)}
        />
      );
    case "mail":
      return (
        <MailSectionForm
          value={value as MailSection}
          onChange={(next) => onChange(next as Record<string, unknown>)}
        />
      );
    case "giveaways":
      return (
        <GiveawaysSectionForm
          value={value as GiveawaysSection}
          onChange={(next) => onChange(next as Record<string, unknown>)}
        />
      );
    case "outbound":
      return (
        <OutboundSectionForm
          value={value as OutboundSection}
          onChange={(next) => onChange(next as Record<string, unknown>)}
        />
      );
    case "moderators":
      return (
        <ModeratorsSectionForm
          value={value as ModeratorsSection}
          onChange={(next) => onChange(next as Record<string, unknown>)}
        />
      );
    case "topicAuthor":
      return (
        <TopicAuthorSectionForm
          value={value as TopicAuthorSection}
          onChange={(next) => onChange(next as Record<string, unknown>)}
        />
      );
  }
}
