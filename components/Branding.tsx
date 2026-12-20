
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
      <div className={`${size === 'sm' ? 'w-40' : size === 'md' ? 'w-64' : 'w-80'} mb-4`}>
        <img src="/optillio-logo.svg" alt="OPTILLIO" className="block w-full h-auto" />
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
