import React from 'react';

// this is a debug component that is used to list various things that might
// be useful for debugging such as cross origin errors, etc.
function Debug() {
  return (
    <div style={{ width: '100%', height: '100%' }}>
      <div className="flex h-screen w-screen items-center justify-center">
        <div className="bg-popover mx-auto space-y-2 rounded-lg py-8 px-8 drop-shadow-md">
          <img
            className="mx-auto block h-14"
            src="./ohif-logo.svg"
            alt="OHIF"
          />
          <div className="space-y-2 pt-4 text-center">
            <div className="flex flex-col items-center justify-center">
              <p className="text-primary mt-4 text-xl font-semibold">Debug Information</p>
              {/* Since 3.9, OHIF loads volumes without SharedArrayBuffer, so cross-origin
                  isolation is no longer required. It is shown for information only. */}
              <div className="mt-4 flex items-center space-x-2">
                <p className="text-md text-foreground">Cross Origin Isolated (COOP/COEP)</p>
                <p className="text-md text-muted-foreground">
                  {window.crossOriginIsolated ? 'Yes' : 'No'} (not required)
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default Debug;
