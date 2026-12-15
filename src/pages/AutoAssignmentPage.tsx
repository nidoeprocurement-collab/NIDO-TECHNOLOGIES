import { useState } from "react";
import { ArrowLeft, ClipboardList, PackageCheck, Zap } from "lucide-react";
import { Link } from "react-router-dom";
import AutoAssignmentDemo from "@/components/auto-assignment-demo/AutoAssignmentDemo";

export default function AutoAssignmentPage() {
  const [activeTab, setActiveTab] = useState<"order" | "purchase_order">("order");

  return (
    <div className="min-h-screen bg-white">
      <div className="w-full px-2 py-2 sm:px-4 md:px-6 md:py-6">
        <Link
          to="/configuration"
          className="mb-5 inline-flex items-center gap-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <ArrowLeft className="h-4 w-4" />
          Configuration
        </Link>

        <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-blue-50">
              <Zap className="h-5 w-5 text-blue-600" />
            </div>
            <div>
              <h1 className="text-2xl font-bold text-slate-800">Auto Assignment Configuration</h1>
              <p className="text-sm text-muted-foreground">
                Configure live tier-based rotation rules for client orders and vendor purchase orders.
              </p>
            </div>
          </div>

          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-1">
            <button
              type="button"
              onClick={() => setActiveTab("order")}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
                activeTab === "order"
                  ? "bg-white text-blue-700 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <ClipboardList className="h-3.5 w-3.5" />
              Order Assignment Control
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("purchase_order")}
              className={`inline-flex items-center gap-2 rounded-lg px-4 py-2 text-xs font-semibold transition-colors ${
                activeTab === "purchase_order"
                  ? "bg-white text-blue-700 shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <PackageCheck className="h-3.5 w-3.5" />
              Purchase Order Assignment Control
            </button>
          </div>
        </div>

        <AutoAssignmentDemo key={activeTab} mode={activeTab} />
      </div>
    </div>
  );
}
