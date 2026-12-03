/**
 * Named SSR HTML slot renderer (ADR 0033): renders every active Feature
 * contribution for a slot in registration order inside Core surfaces.
 */
import type { ActiveModulePipeline } from '../modules/host'
import type { DeskSlotName, SlotRenderContext } from '../modules/types'
import { joinHtml, type SafeHtml } from './escape'

export function renderSlot(
  pipeline: ActiveModulePipeline,
  slot: DeskSlotName,
  ctx: SlotRenderContext,
): SafeHtml {
  const renderers = pipeline.slotRenderers(slot)
  if (renderers.length === 0) return joinHtml([])
  return joinHtml(renderers.map((render) => render(ctx)))
}
