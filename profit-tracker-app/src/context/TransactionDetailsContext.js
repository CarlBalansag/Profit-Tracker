import { createContext, useContext } from 'react';

// Opens the transaction detail window for one purchase or sale from any page:
// open({ inventoryId, saleId }). Null outside the app shell (tests, login).
export const TransactionDetailsContext = createContext(null);

export const useOpenTransaction = () => useContext(TransactionDetailsContext);
