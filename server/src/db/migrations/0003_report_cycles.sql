CREATE INDEX "operations_search_idx" ON "operations" USING btree ("search_id");--> statement-breakpoint
CREATE INDEX "operations_type_booking_idx" ON "operations" USING btree ("type","booking_id");--> statement-breakpoint
CREATE INDEX "operations_parent_idx" ON "operations" USING btree ("parent_operation_id");