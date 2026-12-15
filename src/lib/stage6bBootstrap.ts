import { hydrateContractsFromSupabase } from './clientDataStore';
import { hydratePaymentReceiptsFromSupabase } from './paymentReceiptStore';
import { hydrateQuotesFromSupabase } from './quoteStore';
import { hydrateRecurringInvoicesFromSupabase } from './recurringInvoiceStore';
import { hydrateSalesOrdersFromSupabase } from './salesOrderStore';
import { hydrateServiceRequestsFromSupabase } from './serviceRequestsStore';
import { hydrateSlaAlertsFromSupabase } from './slaAlertStore';
import { hydrateSlaEngineFromSupabase } from './slaEngine';
import { hydrateSupportTicketsFromSupabase } from './supportTicketStore';
import { hydrateTaxEngineFromSupabase } from './taxEngine';
import { hydrateVendorPriceEngineSettingsFromSupabase } from './priceEngineStore';
import { hydrateTransactionSettingsFromSupabase } from './transactionSettings/service';
import { hydrateReportCenterFromSupabase } from './reportCenterStore';
import { hydrateInvoicesFromSupabase } from './invoiceStore';
import { hydrateClientsFromSupabase } from './clientStore';
import { hydrateMasterCatalogueFromSupabase } from './masterCatalogueApi';
import {
  hydrateLiveAssignmentConfigFromSupabase,
  hydrateLivePOAssignmentConfigFromSupabase,
} from './liveAssignmentStore';

let hydratedSessionUserId: string | null = null;

export function resetStage6bBootstrap(): void {
  hydratedSessionUserId = null;
}

export async function hydrateStage6bModulesForUser(userId: string): Promise<void> {
  if (!userId || hydratedSessionUserId === userId) return;
  hydratedSessionUserId = userId;
  await Promise.allSettled([
    hydrateClientsFromSupabase(),
    hydrateMasterCatalogueFromSupabase(),
    hydrateContractsFromSupabase(),
    hydrateServiceRequestsFromSupabase(),
    hydrateSupportTicketsFromSupabase(),
    hydrateSlaAlertsFromSupabase(),
    hydrateQuotesFromSupabase(),
    hydrateSalesOrdersFromSupabase(),
    hydrateRecurringInvoicesFromSupabase(),
    hydratePaymentReceiptsFromSupabase(),
    hydrateTaxEngineFromSupabase(),
    hydrateSlaEngineFromSupabase(),
    hydrateVendorPriceEngineSettingsFromSupabase(),
    hydrateTransactionSettingsFromSupabase(),
    hydrateReportCenterFromSupabase(),
    hydrateInvoicesFromSupabase(),
    hydrateLiveAssignmentConfigFromSupabase(),
    hydrateLivePOAssignmentConfigFromSupabase(),
  ]);
}
