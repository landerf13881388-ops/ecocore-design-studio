import type {
  EcoBotActivityItem,
  EcoBotMessage,
  EcoBotMessageSegment,
} from './types';

/**
 * Pure chronological segment engine for EcoBot assistant turns.
 * Keeps model prose and tool-execution blocks interleaved in exact execution
 * order (Claude Code / Google AI Studio / Hermes Agent style):
 * - Consecutive tool calls without intervening text merge into one adaptive
 *   status block that smoothly morphs its live label (e.g. Analyzing -> Working -> Editing).
 * - Text emitted after tools always starts a fresh prose block below that tool block.
 */

export function appendThinkingDeltaToSegments(
  segments: readonly EcoBotMessageSegment[],
  delta: string,
  makeId: () => string,
  durationMs?: number,
): readonly EcoBotMessageSegment[] {
  if (delta.length === 0) return segments;
  const last = segments[segments.length - 1];
  if (last !== undefined && last.type === 'thinking') {
    const next = segments.slice();
    next[next.length - 1] = {
      ...last,
      text: (last.text + delta).slice(0, 24_000),
      active: true,
      ...(durationMs !== undefined ? { durationMs } : {}),
    };
    return next;
  }
  return [
    ...segments,
    {
      id: makeId(),
      type: 'thinking',
      text: delta.slice(0, 24_000),
      active: true,
      ...(durationMs !== undefined ? { durationMs } : {}),
    },
  ];
}

export function finalizeActiveThinkingSegment(
  segments: readonly EcoBotMessageSegment[],
  durationMs?: number,
): readonly EcoBotMessageSegment[] {
  if (segments.length === 0) return segments;
  let changed = false;
  const next = segments.map((seg, idx) => {
    if (seg.type !== 'thinking') return seg;
    const isLast = idx === segments.length - 1;
    if (!seg.active && !(isLast && durationMs !== undefined && seg.durationMs !== durationMs)) {
      return seg;
    }
    changed = true;
    return {
      ...seg,
      active: false,
      ...(isLast && durationMs !== undefined ? { durationMs } : {}),
    };
  });
  return changed ? next : segments;
}

export function appendTextDeltaToSegments(
  segments: readonly EcoBotMessageSegment[],
  delta: string,
  makeId: () => string,
): readonly EcoBotMessageSegment[] {
  if (delta.length === 0) return segments;
  const last = segments[segments.length - 1];
  if (last !== undefined && last.type === 'text') {
    const next = segments.slice();
    next[next.length - 1] = {
      ...last,
      text: last.text + delta,
    };
    return next;
  }
  return [
    ...segments,
    {
      id: makeId(),
      type: 'text',
      text: delta,
    },
  ];
}

export function appendActivityToSegments(
  segments: readonly EcoBotMessageSegment[],
  activityId: string,
  makeId: () => string,
): readonly EcoBotMessageSegment[] {
  const last = segments[segments.length - 1];
  if (last !== undefined && last.type === 'tools') {
    if (last.activityIds.includes(activityId)) return segments;
    const next = segments.slice();
    next[next.length - 1] = {
      ...last,
      activityIds: [...last.activityIds, activityId],
    };
    return next;
  }
  return [
    ...segments,
    {
      id: makeId(),
      type: 'tools',
      activityIds: [activityId],
    },
  ];
}

export function flattenSegmentsText(
  segments: readonly EcoBotMessageSegment[],
): string {
  const parts: string[] = [];
  for (const seg of segments) {
    if (seg.type === 'text') {
      const trimmed = seg.text.trim();
      if (trimmed.length > 0) {
        parts.push(trimmed);
      }
    }
  }
  return parts.join('\n\n');
}

export function stripPlaceholderOrErrorFromSegments(
  segments: readonly EcoBotMessageSegment[],
  errorOrPlaceholder?: string,
): readonly EcoBotMessageSegment[] {
  const target = errorOrPlaceholder?.trim();
  if (!target || segments.length === 0) return segments;
  const last = segments[segments.length - 1];
  if (last === undefined || last.type !== 'text') return segments;
  const trimmed = last.text.trim();
  if (trimmed === target) {
    return segments.slice(0, -1);
  }
  if (trimmed.endsWith(target)) {
    const cleaned = trimmed.slice(0, -target.length).trimEnd();
    if (cleaned.length === 0) {
      return segments.slice(0, -1);
    }
    const next = segments.slice();
    next[next.length - 1] = { ...last, text: cleaned };
    return next;
  }
  return segments;
}

export interface ResolvedDisplaySegment {
  readonly id: string;
  readonly type: 'thinking' | 'text' | 'tools';
  readonly text?: string;
  readonly durationMs?: number;
  readonly active?: boolean;
  readonly activities?: readonly EcoBotActivityItem[];
}

/**
 * Resolves chronological segments for rendering in `EcoBotChatPanel`, with
 * graceful backward-compatible fallback for older saved messages without `segments`
 * or without interleaved `thinking` segments.
 */
export function resolveDisplaySegments(
  message: EcoBotMessage,
  turnActivities: readonly EcoBotActivityItem[],
): readonly ResolvedDisplaySegment[] {
  const activityById = new Map<string, EcoBotActivityItem>();
  for (const act of turnActivities) {
    activityById.set(act.id, act);
  }

  if (Array.isArray(message.segments) && message.segments.length > 0) {
    const usedActivityIds = new Set<string>();
    const resolved: ResolvedDisplaySegment[] = [];
    let hasThinkingSeg = false;
    for (const seg of message.segments) {
      if (seg.type === 'thinking') {
        if (seg.text.trim().length > 0 || seg.active === true) {
          hasThinkingSeg = true;
          resolved.push({
            id: seg.id,
            type: 'thinking',
            text: seg.text,
            ...(seg.durationMs !== undefined ? { durationMs: seg.durationMs } : {}),
            ...(seg.active !== undefined ? { active: seg.active } : {}),
          });
        }
      } else if (seg.type === 'text') {
        if (seg.text.trim().length > 0) {
          resolved.push({
            id: seg.id,
            type: 'text',
            text: seg.text,
          });
        }
      } else {
        const items: EcoBotActivityItem[] = [];
        for (const aid of seg.activityIds) {
          const found = activityById.get(aid);
          if (found !== undefined) {
            usedActivityIds.add(aid);
            items.push(found);
          }
        }
        if (items.length > 0) {
          resolved.push({
            id: seg.id,
            type: 'tools',
            activities: items,
          });
        }
      }
    }

    // Legacy fallback: older turns stored a single top-level thinkingText without thinking segments
    if (!hasThinkingSeg && (message.thinkingText?.trim().length ?? 0) > 0) {
      resolved.unshift({
        id: `${message.id}_legacy_thinking`,
        type: 'thinking',
        text: message.thinkingText ?? '',
        ...(message.thinkingDurationMs !== undefined ? { durationMs: message.thinkingDurationMs } : {}),
        active: false,
      });
    }

    // Include any orphan activities not referenced in segments (defensive safety)
    const orphanActivities = turnActivities.filter((a) => !usedActivityIds.has(a.id));
    if (orphanActivities.length > 0) {
      resolved.push({
        id: `${message.id}_orphan_tools`,
        type: 'tools',
        activities: orphanActivities,
      });
    }
    return resolved;
  }

  // Legacy fallback for conversations saved prior to chronological segments
  const legacy: ResolvedDisplaySegment[] = [];
  if ((message.thinkingText?.trim().length ?? 0) > 0) {
    legacy.push({
      id: `${message.id}_legacy_thinking`,
      type: 'thinking',
      text: message.thinkingText ?? '',
      ...(message.thinkingDurationMs !== undefined ? { durationMs: message.thinkingDurationMs } : {}),
      active: false,
    });
  }
  if (turnActivities.length > 0) {
    legacy.push({
      id: `${message.id}_legacy_tools`,
      type: 'tools',
      activities: turnActivities,
    });
  }
  if (message.text.trim().length > 0) {
    legacy.push({
      id: `${message.id}_legacy_text`,
      type: 'text',
      text: message.text,
    });
  }
  return legacy;
}

export interface ToolGroupPresentation {
  /** Primary display label (morphs dynamically while active, concise summary when settled). */
  readonly label: string;
  /** Whether this tool group is currently live/animated. */
  readonly isActive: boolean;
  /** Visual semantic tone for badge/icon styling. */
  readonly tone: 'running' | 'success' | 'warning' | 'error';
  /** Total step count inside this group. */
  readonly stepCount: number;
  /** Count of failed steps inside this group. */
  readonly errorCount: number;
  /** Total elapsed milliseconds across the group (if settled). */
  readonly durationMs: number | null;
}

function livePhraseForActivity(act: EcoBotActivityItem): string {
  switch (act.toolName) {
    case 'get_workspace_summary':
      return 'Analyzing project environment…';
    case 'list_projects':
      return 'Listing studio projects…';
    case 'export_project':
      return 'Exporting project files…';
    case 'inspect_node_tree':
      return 'Reading layer hierarchy…';
    case 'capture_artboard_snapshot':
      return 'Reviewing visual layout…';
    case 'create_artboard':
      return 'Creating artboard…';
    case 'create_frame':
      return 'Building layout containers…';
    case 'create_shape':
      return 'Drawing vector shapes…';
    case 'create_text':
      return 'Adding typography…';
    case 'update_node':
      return 'Editing layer properties…';
    case 'configure_auto_layout':
      return 'Refining Auto Layout…';
    case 'reparent_or_reorder_node':
      return 'Organizing layers…';
    case 'delete_node':
      return 'Removing layer…';
    case 'upsert_variable':
      return 'Updating design tokens…';
    case 'undo_last_action':
      return 'Undoing previous step…';
    case 'redo_action':
      return 'Redoing step…';
    case 'create_motion_clip':
      return 'Creating EcoMotion timeline…';
    case 'apply_motion_preset':
      return 'Animating layers…';
    case 'register_motion_asset':
      return 'Publishing Motion Asset…';
    case 'list_ecoflow_graph':
      return 'Inspecting EcoFlow graph…';
    case 'add_ecoflow_node':
      return 'Adding EcoFlow logic…';
    case 'update_ecoflow_node':
      return 'Configuring EcoFlow node…';
    case 'connect_ecoflow_ports':
      return 'Wiring EcoFlow interactions…';
    case 'arrange_ecoflow_graph':
      return 'Organizing EcoFlow layout…';
    case 'group_ecoflow_nodes':
      return 'Grouping EcoFlow nodes…';
    case 'remove_ecoflow_nodes':
      return 'Cleaning up EcoFlow nodes…';
    case 'get_code_files':
      return 'Reading EcoCode files…';
    case 'set_code_format':
      return 'Switching EcoCode format…';
    case 'write_code_file':
      return 'Writing EcoCode…';
    case 'patch_code_file':
      return 'Editing EcoCode…';
    case 'reset_code_file':
      return 'Resetting EcoCode to Design…';
    case 'sync_code_to_design':
      return 'Syncing EcoCode to Design canvas…';
    case 'switch_workspace_tab':
      return 'Switching workspace…';
    case 'simulate_ecoflow_interaction':
      return 'Testing live interactions…';
    case 'control_present':
      return 'Updating Present preview…';
    default:
      return act.label || 'Working…';
  }
}

function settledSinglePhrase(act: EcoBotActivityItem): string {
  if (act.status === 'aborted') return `Stopped during ${act.toolName ?? 'step'}`;
  switch (act.toolName) {
    case 'get_workspace_summary':
      return 'Analyzed project environment';
    case 'list_projects':
      return 'Listed studio projects';
    case 'export_project':
      return 'Exported project files';
    case 'inspect_node_tree':
      return 'Inspected layer hierarchy';
    case 'capture_artboard_snapshot':
      return 'Reviewed visual snapshot';
    case 'create_artboard':
      return 'Created artboard';
    case 'create_frame':
      return 'Built frame layout';
    case 'create_shape':
      return 'Drew vector shape';
    case 'create_text':
      return 'Added text layer';
    case 'update_node':
      return 'Edited layer';
    case 'configure_auto_layout':
      return 'Configured Auto Layout';
    case 'reparent_or_reorder_node':
      return 'Reordered layers';
    case 'delete_node':
      return 'Removed layer';
    case 'upsert_variable':
      return 'Updated design variable';
    case 'undo_last_action':
      return 'Undid previous step';
    case 'redo_action':
      return 'Redid step';
    case 'create_motion_clip':
      return 'Created EcoMotion clip';
    case 'apply_motion_preset':
      return 'Applied EcoMotion animation';
    case 'register_motion_asset':
      return 'Registered Motion Asset';
    case 'list_ecoflow_graph':
      return 'Inspected EcoFlow graph';
    case 'add_ecoflow_node':
      return 'Added EcoFlow node';
    case 'update_ecoflow_node':
      return 'Updated EcoFlow node';
    case 'connect_ecoflow_ports':
      return 'Wired EcoFlow ports';
    case 'arrange_ecoflow_graph':
      return 'Organized EcoFlow layout';
    case 'group_ecoflow_nodes':
      return 'Grouped EcoFlow nodes';
    case 'remove_ecoflow_nodes':
      return 'Removed EcoFlow nodes';
    case 'get_code_files':
      return 'Inspected EcoCode files';
    case 'set_code_format':
      return 'Switched EcoCode format';
    case 'write_code_file':
      return 'Wrote EcoCode file';
    case 'patch_code_file':
      return 'Edited EcoCode file';
    case 'reset_code_file':
      return 'Reset EcoCode to Design';
    case 'sync_code_to_design':
      return 'Synced EcoCode to Design';
    case 'switch_workspace_tab':
      return 'Switched workspace tab';
    case 'simulate_ecoflow_interaction':
      return 'Verified live interaction';
    case 'control_present':
      return 'Updated Present preview';
    default:
      return act.label.replace(/\.{3}$|…$/, '');
  }
}

/**
 * Computes the dynamic live status or concise settled summary for a chronological tool group.
 */
export function describeToolGroupStatus(
  activities: readonly EcoBotActivityItem[],
  options: {
    readonly isTailOfStreamingTurn: boolean;
    readonly liveStatusText?: string | undefined;
  },
): ToolGroupPresentation {
  const stepCount = activities.length;
  const errorCount = activities.filter((a) => a.status === 'error').length;
  const abortedCount = activities.filter((a) => a.status === 'aborted').length;
  const runningAct = [...activities]
    .reverse()
    .find((a) => a.status === 'running' || a.status === 'awaiting-approval');

  const isActive = runningAct !== undefined || options.isTailOfStreamingTurn;

  if (runningAct !== undefined) {
    const label =
      runningAct.status === 'awaiting-approval'
        ? `Awaiting approval: ${runningAct.detail ?? runningAct.label}`
        : livePhraseForActivity(runningAct);
    return {
      label,
      isActive: true,
      tone: 'running',
      stepCount,
      errorCount,
      durationMs: null,
    };
  }

  if (options.isTailOfStreamingTurn) {
    const live = options.liveStatusText?.trim();
    return {
      label: live && live.length > 0 ? live : 'Working…',
      isActive: true,
      tone: 'running',
      stepCount,
      errorCount,
      durationMs: null,
    };
  }

  // Settled tool group summary
  let durationMs: number | null = null;
  if (activities.length > 0) {
    let minStart = Number.POSITIVE_INFINITY;
    let maxEnd = 0;
    for (const a of activities) {
      if (a.startedAt < minStart) minStart = a.startedAt;
      const end = a.finishedAt ?? a.startedAt;
      if (end > maxEnd) maxEnd = end;
    }
    if (Number.isFinite(minStart) && maxEnd >= minStart) {
      durationMs = maxEnd - minStart;
    }
  }

  const tone: ToolGroupPresentation['tone'] =
    errorCount === stepCount && stepCount > 0
      ? 'error'
      : errorCount > 0 || abortedCount > 0
        ? 'warning'
        : 'success';

  if (stepCount === 1 && activities[0] !== undefined) {
    return {
      label: settledSinglePhrase(activities[0]),
      isActive: false,
      tone,
      stepCount,
      errorCount,
      durationMs,
    };
  }

  const categories = new Set(activities.map((a) => a.category));
  const hasUndo = activities.some(
    (a) => a.toolName === 'undo_last_action' || a.toolName === 'redo_action',
  );
  const onlyInspect =
    categories.size > 0 &&
    [...categories].every((c) => c === 'inspect' || c === 'present');

  let baseSummary = 'Completed actions';
  if (onlyInspect) {
    baseSummary = categories.has('present')
      ? 'Inspected & verified preview'
      : 'Analyzed project environment';
  } else if (categories.has('design') && categories.has('ecoflow')) {
    baseSummary = 'Designed & wired interactions';
  } else if (categories.has('design') && categories.has('motion')) {
    baseSummary = 'Designed & animated canvas';
  } else if (categories.has('ecoflow')) {
    baseSummary = 'Built EcoFlow logic';
  } else if (categories.has('motion')) {
    baseSummary = 'Animated in EcoMotion';
  } else if (categories.has('code')) {
    baseSummary = 'Edited code & live preview';
  } else if (categories.has('design')) {
    baseSummary = hasUndo ? 'Edited & refined design' : 'Edited canvas design';
  }

  return {
    label: `${baseSummary} · ${stepCount} steps`,
    isActive: false,
    tone,
    stepCount,
    errorCount,
    durationMs,
  };
}
