import { Body, Controller, Delete, Get, Param, Patch, Post, Put } from '@nestjs/common';
import { Viewer } from '../auth/auth.types';
import { CurrentViewer, RequireSession, tenantIdOf } from '../auth/session.guard';
import { parseOr400 } from '../common/validation';
import {
  addRecipientSchema,
  createSubscriptionSchema,
  recipientIdParam,
  regulatorKeyParam,
  replaceRecipientsSchema,
  updateRecipientSchema,
  updateSubscriptionSchema,
} from './dto/subscription.dto';
import { SubscriptionsService } from './subscriptions.service';


@Controller('me/subscriptions')
export class SubscriptionsController {
  constructor(private readonly subscriptions: SubscriptionsService) {}


  @Get()
  @RequireSession('tenant')
  list(@CurrentViewer() viewer: Viewer) {
    return this.subscriptions.listSubscriptions(tenantIdOf(viewer));
  }

  @Post()
  @RequireSession('tenant-admin')
  subscribe(@CurrentViewer() viewer: Viewer, @Body() body: unknown) {
    return this.subscriptions.subscribe(tenantIdOf(viewer), viewer.email, parseOr400(createSubscriptionSchema, body));
  }

  @Get(':key')
  @RequireSession('tenant')
  get(@CurrentViewer() viewer: Viewer, @Param('key') key: string) {
    return this.subscriptions.getSubscription(tenantIdOf(viewer), parseOr400(regulatorKeyParam, key));
  }

  @Patch(':key')
  @RequireSession('tenant-admin')
  update(@CurrentViewer() viewer: Viewer, @Param('key') key: string, @Body() body: unknown) {
    return this.subscriptions.updateSubscription(
      tenantIdOf(viewer),
      viewer.email,
      parseOr400(regulatorKeyParam, key),
      parseOr400(updateSubscriptionSchema, body),
    );
  }

  @Delete(':key')
  @RequireSession('tenant-admin')
  unsubscribe(@CurrentViewer() viewer: Viewer, @Param('key') key: string) {
    return this.subscriptions.unsubscribe(tenantIdOf(viewer), viewer.email, parseOr400(regulatorKeyParam, key));
  }


  @Get(':key/recipients')
  @RequireSession('tenant')
  listRecipients(@CurrentViewer() viewer: Viewer, @Param('key') key: string) {
    return this.subscriptions.listRecipients(tenantIdOf(viewer), parseOr400(regulatorKeyParam, key));
  }

  @Post(':key/recipients')
  @RequireSession('tenant-admin')
  addRecipient(@CurrentViewer() viewer: Viewer, @Param('key') key: string, @Body() body: unknown) {
    return this.subscriptions.addRecipient(
      tenantIdOf(viewer),
      viewer.email,
      parseOr400(regulatorKeyParam, key),
      parseOr400(addRecipientSchema, body),
    );
  }

  @Put(':key/recipients')
  @RequireSession('tenant-admin')
  replaceRecipients(@CurrentViewer() viewer: Viewer, @Param('key') key: string, @Body() body: unknown) {
    return this.subscriptions.replaceRecipients(
      tenantIdOf(viewer),
      viewer.email,
      parseOr400(regulatorKeyParam, key),
      parseOr400(replaceRecipientsSchema, body),
    );
  }

  @Patch(':key/recipients/:id')
  @RequireSession('tenant-admin')
  updateRecipient(@CurrentViewer() viewer: Viewer, @Param('key') key: string, @Param('id') id: string, @Body() body: unknown) {
    return this.subscriptions.updateRecipient(
      tenantIdOf(viewer),
      viewer.email,
      parseOr400(regulatorKeyParam, key),
      parseOr400(recipientIdParam, id),
      parseOr400(updateRecipientSchema, body),
    );
  }

  @Delete(':key/recipients/:id')
  @RequireSession('tenant-admin')
  removeRecipient(@CurrentViewer() viewer: Viewer, @Param('key') key: string, @Param('id') id: string) {
    return this.subscriptions.removeRecipient(
      tenantIdOf(viewer),
      viewer.email,
      parseOr400(regulatorKeyParam, key),
      parseOr400(recipientIdParam, id),
    );
  }





}
