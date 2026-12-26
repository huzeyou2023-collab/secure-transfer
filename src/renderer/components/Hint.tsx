import React from 'react';
import { useHintLevel } from '../hint-level';

export interface HintProps {
  brief: React.ReactNode;
  detailed: React.ReactNode;
  full: React.ReactNode;
  className?: string;
  as?: 'div' | 'span';
  style?: React.CSSProperties;
}

export const Hint: React.FC<HintProps> = ({ brief, detailed, full, className = 'settings-hint', as = 'div', style }) => {
  const level = useHintLevel();
  if (level === 'off') return null;
  const Tag = as;
  return <Tag className={className} style={style}>{level === 'brief' ? brief : level === 'detailed' ? detailed : full}</Tag>;
};
