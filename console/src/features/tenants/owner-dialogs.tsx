import { useMutation, useQueryClient } from '@tanstack/react-query'
import { PencilIcon, UserRoundCogIcon } from 'lucide-react'
import { toast } from 'sonner'

import { Form, formValidation, submitMutation, useAppForm } from '@/components/form/form'
import { FormDialog } from '@/components/form/form-dialog'
import { Button } from '@/components/ui/button'
import { DialogClose, DialogFooter } from '@/components/ui/dialog'
import { changeTenantOwner, renameTenant } from '@/features/tenants/tenant-owner.functions'
import { type ChangeTenantOwnerInput, type RenameTenantInput, changeTenantOwnerInput, previousOwnerOptions, renameTenantInput } from '@/features/tenants/tenants.schemas'

/** Operator (implement/34): renames the tenant, its console organization and the label new invitations carry. */
export function RenameTenantDialog({ tenantId, name }: { tenantId: string; name: string }) {
  return (
    <FormDialog
      trigger={
        <Button size="sm" variant="outline">
          <PencilIcon />
          Rename
        </Button>
      }
      title="Rename the organization"
      description="Operators, the tenant portal and new connection invitations show the new name. Wallets that already connected keep the old one. Portal links do not change."
    >
      {({ close }) => <RenameTenantForm tenantId={tenantId} name={name} onDone={close} />}
    </FormDialog>
  )
}

function RenameTenantForm({ tenantId, name, onDone }: { tenantId: string; name: string; onDone: () => void }) {
  const queryClient = useQueryClient()
  const rename = useMutation({
    mutationFn: (input: RenameTenantInput) => renameTenant({ data: { tenantId, ...input } }),
    onSuccess: async (tenant) => {
      await queryClient.invalidateQueries({ queryKey: ['ops', 'tenant', tenantId] })
      await queryClient.invalidateQueries({ queryKey: ['ops', 'tenant-overview'] })
      toast.success(`Renamed to ${tenant.name}.`)
    },
  })
  const form = useAppForm({
    defaultValues: { name } satisfies RenameTenantInput,
    validationLogic: formValidation,
    validators: { onDynamic: renameTenantInput },
    onSubmit: ({ value }) => submitMutation(rename, value, onDone),
  })
  return (
    <Form form={form}>
      <form.FormError error={rename.error} />
      <form.AppField name="name">{(field) => <field.TextField label="Organization name" autoComplete="off" autoFocus />}</form.AppField>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <form.SubmitButton pendingLabel="Renaming…">Rename</form.SubmitButton>
      </DialogFooter>
    </Form>
  )
}

/** Operator (implement/34): makes someone else the organization's one owner. */
export function ChangeOwnerDialog({ tenantId, organizationName }: { tenantId: string; organizationName: string }) {
  return (
    <FormDialog
      trigger={
        <Button size="sm" variant="outline">
          <UserRoundCogIcon />
          Change owner
        </Button>
      }
      title={`Change the owner of ${organizationName}`}
      description="An organization has one owner, and only an operator changes who it is. Both the new and the previous owner get an email."
    >
      {({ close }) => <ChangeOwnerForm tenantId={tenantId} onDone={close} />}
    </FormDialog>
  )
}

function ChangeOwnerForm({ tenantId, onDone }: { tenantId: string; onDone: () => void }) {
  const queryClient = useQueryClient()
  const change = useMutation({
    mutationFn: (input: ChangeTenantOwnerInput) => changeTenantOwner({ data: { tenantId, ...input } }),
    onSuccess: async (result) => {
      await queryClient.invalidateQueries({ queryKey: ['ops', 'tenant', tenantId, 'organization'] })
      toast.success(result.passwordLinkSent ? `${result.ownerEmail} is the owner and received a link to set a password.` : `${result.ownerEmail} is the owner.`)
    },
  })
  const form = useAppForm({
    defaultValues: { ownerEmail: '', ownerName: '', previousOwner: 'admin' } as ChangeTenantOwnerInput,
    validationLogic: formValidation,
    validators: { onDynamic: changeTenantOwnerInput },
    onSubmit: ({ value }) => submitMutation(change, value, onDone),
  })
  return (
    <Form form={form}>
      <form.FormError error={change.error} />
      <form.AppField name="ownerEmail">
        {(field) => <field.TextField label="New owner's email" type="email" autoComplete="off" autoFocus description="A member of the organization, another account, or a new one." />}
      </form.AppField>
      <form.AppField name="ownerName">{(field) => <field.TextField label="Name" autoComplete="off" description="Only needed when the email has no account yet." />}</form.AppField>
      <form.AppField name="previousOwner">{(field) => <field.ComboboxField label="The previous owner" options={previousOwnerOptions} />}</form.AppField>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <form.SubmitButton pendingLabel="Changing…">Change owner</form.SubmitButton>
      </DialogFooter>
    </Form>
  )
}
