/**
 * Position sizing engine
 *
 * Keeps the original single-action suggestion fields for compatibility,
 * while also producing a staged buy plan that can be shown in emails/UI.
 */

export interface PositionInput {
  totalCapital: number;
  availableCash: number;
  currentPrice: number;
  score: number;
  existingShares?: number;
  existingAvgCost?: number;
  confirmationLevel?: 'full' | 'partial';
}

export interface PositionPlanStage {
  id: string;
  label: string;
  targetPct: number;
  suggestedShares: number;
  suggestedAmount: number;
  trigger: string;
}

export interface PositionSuggestion {
  action: 'buy' | 'add';
  suggestedShares: number;
  suggestedPrice: number;
  suggestedAmount: number;
  targetPct: number;
  notes: string;
  plan: PositionPlanStage[];
}

function getTargetPct(score: number, confirmationLevel: 'full' | 'partial' = 'full'): number {
  const multiplier = confirmationLevel === 'partial' ? 0.8 : 1;

  if (score >= 90) return 0.2 * multiplier;
  if (score >= 80) return 0.15 * multiplier;
  if (score >= 70) return 0.1 * multiplier;
  return 0.05 * multiplier;
}

function getStageWeights(score: number, isAdd: boolean): number[] {
  if (isAdd) return [0.5, 0.3, 0.2];
  if (score >= 90) return [0.45, 0.35, 0.2];
  if (score >= 80) return [0.4, 0.35, 0.25];
  return [0.4, 0.3, 0.3];
}

function getStageTrigger(index: number, isAdd: boolean): string {
  if (isAdd) {
    return [
      'Add on this signal to improve cost basis and rebuild exposure.',
      'Only add the second tranche if the trend confirms or support holds.',
      'Use the final tranche only if momentum is still healthy and cash remains.',
    ][index] ?? 'Add only while the setup remains valid.';
  }

  return [
    'Open a starter position on the current signal.',
    'Deploy the second tranche on a controlled pullback or strong follow-through.',
    'Finish the final tranche only after the move confirms.',
  ][index] ?? 'Buy only while the setup remains valid.';
}

function splitIntoStages(
  totalAmount: number,
  totalPct: number,
  currentPrice: number,
  score: number,
  isAdd: boolean,
): PositionPlanStage[] {
  const weights = getStageWeights(score, isAdd);
  let remainingAmount = totalAmount;
  let remainingPct = totalPct;

  return weights.map((weight, index) => {
    const isLast = index === weights.length - 1;
    const stageAmount = isLast ? remainingAmount : totalAmount * weight;
    const stagePct = isLast ? remainingPct : totalPct * weight;
    const shares = Math.floor(stageAmount / currentPrice);
    const suggestedAmount = parseFloat((shares * currentPrice).toFixed(2));

    remainingAmount -= stageAmount;
    remainingPct -= stagePct;

    return {
      id: `buy_stage_${index + 1}`,
      label: `Batch ${index + 1}`,
      targetPct: parseFloat((stagePct * 100).toFixed(1)),
      suggestedShares: shares,
      suggestedAmount,
      trigger: getStageTrigger(index, isAdd),
    };
  }).filter(stage => stage.suggestedShares > 0);
}

function calcNewAvgCost(
  oldShares: number,
  oldAvgCost: number,
  addShares: number,
  addPrice: number,
): number {
  const total = oldShares + addShares;
  return (oldShares * oldAvgCost + addShares * addPrice) / total;
}

export function calcPosition(input: PositionInput): PositionSuggestion | null {
  const {
    totalCapital,
    availableCash,
    currentPrice,
    score,
    existingShares = 0,
    existingAvgCost = 0,
    confirmationLevel = 'full',
  } = input;

  const isAdd = existingShares > 0;
  const action = isAdd ? 'add' : 'buy';
  let targetAmount = totalCapital * getTargetPct(score, confirmationLevel);

  const cashBuffer = totalCapital * (score >= 90 ? 0.05 : 0.1);
  const spendable = availableCash - cashBuffer;
  if (spendable <= 0) return null;

  const maxSinglePosition = totalCapital * 0.3;
  const existingValue = existingShares * existingAvgCost;
  const remainAllowed = maxSinglePosition - existingValue;
  if (remainAllowed <= 0) return null;

  targetAmount = Math.min(targetAmount, spendable, remainAllowed);
  if (targetAmount < currentPrice) return null;

  const plan = splitIntoStages(
    targetAmount,
    targetAmount / totalCapital,
    currentPrice,
    score,
    isAdd,
  );
  if (plan.length === 0) return null;

  const firstStage = plan[0];
  const notes = isAdd
    ? `Add ${firstStage.suggestedShares} shares now, then complete ${plan.length} staged entries if the setup holds. New estimated average cost: $${calcNewAvgCost(existingShares, existingAvgCost, firstStage.suggestedShares, currentPrice).toFixed(2)}`
    : `Buy ${firstStage.suggestedShares} shares now as the starter entry, then follow the remaining ${plan.length - 1} staged buy steps only if the setup stays valid.`;

  return {
    action,
    suggestedShares: firstStage.suggestedShares,
    suggestedPrice: currentPrice,
    suggestedAmount: firstStage.suggestedAmount,
    targetPct: parseFloat(((targetAmount / totalCapital) * 100).toFixed(1)),
    notes,
    plan,
  };
}
