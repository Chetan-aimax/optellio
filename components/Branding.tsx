
import React from 'react';

interface BrandingProps {
  size?: 'sm' | 'md' | 'lg';
  showSubtitle?: boolean;
}

const Branding: React.FC<BrandingProps> = ({ size = 'md', showSubtitle = true }) => {
  const iconSize = {
    sm: 'w-12 h-12',
    md: 'w-24 h-24',
    lg: 'w-32 h-32'
  };

  const subtitleSize = {
    sm: 'text-xs',
    md: 'text-sm',
    lg: 'text-lg'
  };

  return (
    <div className="flex flex-col items-center text-center">
      <div className={`${iconSize[size]} mb-4`}>
        <svg viewBox="0 0 100 100" fill="none" xmlns="http://www.w3.org/2000/svg" className="w-full h-full drop-shadow-xl">
          <circle cx="50" cy="50" r="50" fill="#1e3a8a"/>
          <circle cx="34" cy="40" r="11" stroke="white" strokeWidth="5"/>
          <circle cx="66" cy="40" r="11" stroke="white" strokeWidth="5"/>
          <path d="M45 40C48 38 52 38 55 40" stroke="white" strokeWidth="5" strokeLinecap="round"/>
          <text x="50" y="78" textAnchor="middle" fill="white" fontFamily="Inter, sans-serif" fontWeight="900" fontSize="15" fontStyle="italic">OPTILLIO</text>
        </svg>
      </div>
      {showSubtitle && (
        <p className={`${subtitleSize[size]} font-black text-slate-500 uppercase tracking-[0.3em] italic opacity-60`}>
          OPTILLIO
        </p>
      )}
    </div>
  );
};

export default Branding;
