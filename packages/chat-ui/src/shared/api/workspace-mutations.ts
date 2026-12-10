import { hashKey, useMutation, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState } from "react";
import type {
  AdministeredUser,
  AdministeredUserIdentity,
  ApiUser,
  ChangeCurrentUserPasswordRequest,
  ConversationListItem,
  ConversationThreadSnapshot,
  CreateApiCredentialRequest,
  CreateAdministeredUserRequest,
  CreateServicePrincipalRequest,
  UpdateAdministeredUserRequest,
  UpdateServicePrincipalRequest,
  UpdateCurrentUserRequest,
  UpsertAdministeredUserIdentityRequest
} from "@work-shape/catalyst-api-client";
import { completedOutput, signOut } from "@work-shape/catalyst-api-client";
import { apiErrorMessage } from "../workspace-utils";
import { updateRailConversations } from "./rail-conversations";
import { useWorkspaceApiClient } from "./workspace-api-client";
import {
  createApiAccessRevealController,
  type RevealedApiCredential
} from "./api-access-reveal-controller";
import { useInstance, type Instance } from "./instance";

interface CollaborationWorkspaceScopedMutationInput {
  collaborationWorkspaceId: string | undefined;
}

/**
 * The four changes of API access. Each is an Operation Run and answers its output once it ran.
 * A change that waits for somebody else's approval changed nothing, and is reported to the
 * screen as a failure with `heldMessage`.
 */
export function useApiAccessMutations(input: {
  /** Where the instance answers, as the revealed credential names it. */
  apiBaseUrl: string;
  authorityKey: string | undefined;
  heldMessage: string;
}) {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();
  const [credentialCreationPending, setCredentialCreationPending] = useState(false);
  const [revealedCredential, setRevealedCredential] = useState<RevealedApiCredential>();
  const revealControllerRef = useRef(createApiAccessRevealController(input.authorityKey));
  revealControllerRef.current.updateAuthority(input.authorityKey);
  const clearRevealedCredential = useCallback(() => setRevealedCredential(undefined), []);

  useEffect(() => {
    setRevealedCredential((current) =>
      current?.authorityKey === input.authorityKey ? current : undefined
    );
  }, [input.authorityKey]);

  const invalidateApiAccess = () => {
    void queryClient.invalidateQueries({
      queryKey: keys.servicePrincipals()
    });
    void queryClient.invalidateQueries({
      queryKey: keys.auditEvents()
    });
  };

  const createPrincipal = useMutation({
    mutationFn: async (mutationInput: CreateServicePrincipalRequest) =>
      completedOutput(
        await client.service_principals.create({ body: mutationInput }),
        input.heldMessage
      ),
    onSuccess: invalidateApiAccess
  });
  const updatePrincipal = useMutation({
    mutationFn: async (mutationInput: {
      principalId: string;
      update: UpdateServicePrincipalRequest;
    }) =>
      completedOutput(
        await client.service_principals.update({
          params: { servicePrincipalId: mutationInput.principalId },
          body: mutationInput.update
        }),
        input.heldMessage
      ),
    onSuccess: invalidateApiAccess
  });
  const createCredential = {
    mutateAsync: async (mutationInput: {
      principalId: string;
      credential: CreateApiCredentialRequest;
    }) => {
      const originAuthority = revealControllerRef.current.captureAuthority();
      setCredentialCreationPending(true);
      try {
        // This call is never held for an approval: its answer is the key, shown once.
        const response = await client.api_credentials.create({
          params: { servicePrincipalId: mutationInput.principalId },
          body: mutationInput.credential
        });
        const acceptedReveal = revealControllerRef.current.accept(originAuthority, {
          secret: response.secret,
          credentialName: response.credential.name,
          serverUrl: input.apiBaseUrl
        });
        if (acceptedReveal) {
          setRevealedCredential(acceptedReveal);
        }
        invalidateApiAccess();
        return response;
      } finally {
        setCredentialCreationPending(false);
      }
    }
  };
  const revokeCredential = useMutation({
    mutationFn: async (credentialId: string) =>
      completedOutput(
        await client.api_credentials.revoke({ params: { credentialId } }),
        input.heldMessage
      ),
    onSuccess: invalidateApiAccess
  });

  return {
    createPrincipal,
    updatePrincipal,
    createCredential,
    revealedCredential:
      revealedCredential?.authorityKey === input.authorityKey ? revealedCredential : undefined,
    clearRevealedCredential,
    revokeCredential,
    isPending:
      createPrincipal.isPending ||
      updatePrincipal.isPending ||
      credentialCreationPending ||
      revokeCredential.isPending
  };
}

export function useDeleteConversationMutation(
  input: CollaborationWorkspaceScopedMutationInput & {
    selectedConversationId: string | undefined;
    clearConversationUploads(conversationId: string): void;
    onDeletedActiveConversation(nextSelectedConversationId: string | undefined): void;
    onDeletedConversation(): void;
    onErrorMessage(message: string | undefined): void;
  }
) {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (conversationId: string) =>
      client.conversations.delete({ params: { conversationId } }),
    onSuccess: (deletedConversation) => {
      let nextSelectedConversationId: string | undefined;
      const deletedActiveConversation = input.selectedConversationId === deletedConversation.id;
      updateRailConversations(
        queryClient,
        keys.conversations(input.collaborationWorkspaceId),
        (currentConversations) => {
          const remainingConversations = currentConversations.filter(
            (conversation) => conversation.id !== deletedConversation.id
          );
          nextSelectedConversationId =
            !input.selectedConversationId || input.selectedConversationId === deletedConversation.id
              ? remainingConversations[0]?.id
              : input.selectedConversationId;
          return remainingConversations;
        }
      );
      queryClient.removeQueries({
        queryKey: keys.thread(deletedConversation.id)
      });
      queryClient.removeQueries({
        queryKey: keys.draftAttachments(deletedConversation.id)
      });
      input.clearConversationUploads(deletedConversation.id);
      if (deletedActiveConversation) {
        input.onDeletedActiveConversation(nextSelectedConversationId);
      }
      input.onDeletedConversation();
      void queryClient.invalidateQueries({
        queryKey: keys.conversations(input.collaborationWorkspaceId)
      });
    },
    onError: (error) => {
      input.onErrorMessage(apiErrorMessage(error, "Delete failed"));
    }
  });
}

export function useRenameConversationMutation(
  input: CollaborationWorkspaceScopedMutationInput & {
    onErrorMessage(message: string | undefined): void;
  }
) {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ conversationId, title }: { conversationId: string; title: string }) =>
      client.conversations.rename({ params: { conversationId }, body: { title } }),
    onSuccess: (updatedConversation) => {
      updateRailConversations(
        queryClient,
        keys.conversations(input.collaborationWorkspaceId),
        (currentConversations) =>
          currentConversations.map((conversation) =>
            conversation.id === updatedConversation.id
              ? { ...conversation, ...updatedConversation }
              : conversation
          )
      );
      queryClient.setQueryData<ConversationThreadSnapshot>(
        keys.thread(updatedConversation.id),
        (current) =>
          current
            ? {
                ...current,
                conversation: updatedConversation
              }
            : current
      );
      input.onErrorMessage(undefined);
      void queryClient.invalidateQueries({
        queryKey: keys.conversations(input.collaborationWorkspaceId)
      });
      void queryClient.invalidateQueries({
        queryKey: keys.auditEvents()
      });
    },
    onError: (error) => {
      input.onErrorMessage(apiErrorMessage(error, "Rename failed"));
    }
  });
}

export function useMoveConversationMutation(input: {
  sourceCollaborationWorkspaceId: string | undefined;
}) {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();
  const conversationsKey = (collaborationWorkspaceId: string | undefined) =>
    keys.conversations(collaborationWorkspaceId);

  return useMutation({
    mutationFn: (mutationInput: {
      conversationId: string;
      collaborationWorkspaceId: string;
      visibility?: ConversationListItem["visibility"];
    }) =>
      client.conversations.move({
        params: { conversationId: mutationInput.conversationId },
        body: {
          collaborationWorkspaceId: mutationInput.collaborationWorkspaceId,
          visibility: mutationInput.visibility
        }
      }),
    onSuccess: (movedConversation, { collaborationWorkspaceId }) => {
      // Dropped from the source list before the refetch lands so the rail never
      // shows a conversation that now lives in another workspace.
      updateRailConversations(
        queryClient,
        conversationsKey(input.sourceCollaborationWorkspaceId),
        (currentConversations) =>
          currentConversations.filter((conversation) => conversation.id !== movedConversation.id)
      );
      for (const listCollaborationWorkspaceId of new Set(
        [input.sourceCollaborationWorkspaceId, collaborationWorkspaceId].filter(
          (candidate): candidate is string => Boolean(candidate)
        )
      )) {
        void queryClient.invalidateQueries({
          queryKey: conversationsKey(listCollaborationWorkspaceId)
        });
      }
      void queryClient.invalidateQueries({
        queryKey: keys.thread(movedConversation.id)
      });
      void queryClient.invalidateQueries({
        queryKey: keys.auditEvents()
      });
    }
  });
}

export function useWorkspaceSignOutMutation(input: { apiBaseUrl: string; onSignedOut(): void }) {
  const { keys } = useInstance();
  const queryClient = useQueryClient();
  const { cancelRequests } = useWorkspaceApiClient();

  return useMutation({
    onMutate: async () => {
      // Stop HTTP requests and query retries before the server revokes the session cookie.
      const resumeRequests = cancelRequests();
      await queryClient.cancelQueries();
      return resumeRequests;
    },
    mutationFn: () => signOut(input.apiBaseUrl),
    onSuccess: () => {
      // Let the shell unmount the old observers before it clears their cache. Clearing it
      // here lets those observers recreate queries with the previous person's workspace.
      queryClient.setQueryData(keys.me(), null);
      input.onSignedOut();
    },
    onError: async (_error, _variables, resumeRequests) => {
      resumeRequests?.();
      await queryClient.invalidateQueries();
    }
  });
}

export function useCancelRunMutation(
  input: CollaborationWorkspaceScopedMutationInput & {
    onErrorMessage(message: string | undefined): void;
  }
) {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (params: { conversationId: string; runId: string }) =>
      client.conversations.runs.cancel({ params, body: { reason: "user_requested" } }),
    onMutate: ({ conversationId, runId }) => {
      queryClient.setQueryData<ConversationThreadSnapshot>(keys.thread(conversationId), (current) =>
        markThreadRunCancelling(current, runId)
      );
    },
    onSuccess: (_response, { conversationId }) => {
      void queryClient.invalidateQueries({
        queryKey: keys.thread(conversationId)
      });
      void queryClient.invalidateQueries({
        queryKey: keys.conversations(input.collaborationWorkspaceId)
      });
      void queryClient.invalidateQueries({
        queryKey: keys.auditEvents()
      });
    },
    onError: (error) => {
      input.onErrorMessage(apiErrorMessage(error, "Cancel failed"));
    }
  });
}

/**
 * A save of the signed-in account's own record. Saves of one account go one after the other,
 * so the last one sent is the one kept, and an answer for an account that is no longer the
 * signed-in one leaves the record of the next one alone.
 */
export function currentUserUpdateOptions(
  input: Instance & { userId: string },
  queryClient: QueryClient
) {
  const { keys } = input;
  const meKey = keys.me();
  return {
    mutationKey: keys.meUpdate(input.userId),
    scope: { id: hashKey(keys.meUpdate(input.userId)) },
    mutationFn: (mutationInput: UpdateCurrentUserRequest) => {
      // A save waits for the earlier ones of its account. Whoever signed in meanwhile holds the
      // session now, so a save of the account before is never sent: it would change theirs.
      // No message of its own: the caller's general one says that it was not saved.
      if (queryClient.getQueryData<ApiUser>(meKey)?.id !== input.userId) {
        return Promise.reject(new Error());
      }
      return input.client.me.update({ body: mutationInput });
    },
    onSuccess: (updatedUser: ApiUser) => {
      queryClient.setQueryData<ApiUser>(meKey, (current) =>
        current?.id === updatedUser.id ? updatedUser : current
      );
      void queryClient.invalidateQueries({
        queryKey: keys.auditEvents()
      });
    }
  };
}

export function useUpdateCurrentUserMutation(input: { userId: string }) {
  const instance = useInstance();
  return useMutation(currentUserUpdateOptions({ ...instance, ...input }, useQueryClient()));
}

/** USAGE-NOTICE-1: the person accepts the instance's usage notice in the version they read. */
export function useAcceptUsageNoticeMutation() {
  const { client } = useInstance();

  return useMutation({
    mutationFn: (mutationInput: { version: string }) =>
      client.me.usage_notice.accept({ body: mutationInput })
  });
}

export function useChangeCurrentUserPasswordMutation() {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (mutationInput: ChangeCurrentUserPasswordRequest) =>
      client.me.password.change({ body: mutationInput }),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: keys.auditEvents()
      });
    }
  });
}

export function useDeleteCurrentUserMutation(input: { onDeleted(): void }) {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => client.me.delete(),
    onSuccess: () => {
      input.onDeleted();
      queryClient.clear();
      void queryClient.invalidateQueries({ queryKey: keys.me() });
    }
  });
}

export function useSuperadminUserMutations(input: { heldMessage: string }) {
  const { client, keys } = useInstance();
  const queryClient = useQueryClient();

  const invalidateSuperadminUsers = () => {
    void queryClient.invalidateQueries({
      queryKey: keys.superadminUsers()
    });
  };
  const invalidateAuditEvents = () => {
    void queryClient.invalidateQueries({
      queryKey: keys.auditEvents()
    });
  };

  const createUser = useMutation({
    mutationFn: async (mutationInput: CreateAdministeredUserRequest) =>
      completedOutput(await client.users.create({ body: mutationInput }), input.heldMessage),
    onSuccess: () => {
      invalidateSuperadminUsers();
      invalidateAuditEvents();
    }
  });
  const updateUser = useMutation({
    mutationFn: async (mutationInput: { userId: string; update: UpdateAdministeredUserRequest }) =>
      completedOutput(
        await client.users.update({
          params: { userId: mutationInput.userId },
          body: mutationInput.update
        }),
        input.heldMessage
      ),
    onSuccess: () => {
      invalidateSuperadminUsers();
      invalidateAuditEvents();
      // A person's roles and rights are what the rights screens read: read them again too.
      queryClient.invalidateQueries({ queryKey: keys.access.all() }).catch(() => undefined);
    }
  });
  const deleteUser = useMutation({
    mutationFn: async (userId: string) =>
      completedOutput(await client.users.delete({ params: { userId } }), input.heldMessage),
    onSuccess: (answer, userId) => {
      // A deleted account leaves the cache; a deleting account stays until the list refreshes.
      if (answer.state === "deleted") {
        queryClient.setQueryData<AdministeredUser[]>(keys.superadminUsers(), (currentUsers = []) =>
          currentUsers.filter((user) => user.id !== userId)
        );
      }
      invalidateSuperadminUsers();
      invalidateAuditEvents();
    }
  });
  const upsertUserIdentity = useMutation({
    mutationFn: async (mutationInput: {
      userId: string;
      identity: UpsertAdministeredUserIdentityRequest;
    }) =>
      completedOutput(
        await client.users.identities.upsert({
          params: { userId: mutationInput.userId },
          body: mutationInput.identity
        }),
        input.heldMessage
      ),
    onSuccess: () => {
      invalidateSuperadminUsers();
      invalidateAuditEvents();
    }
  });
  const deleteUserIdentity = useMutation({
    mutationFn: async (mutationInput: { userId: string; identity: AdministeredUserIdentity }) =>
      completedOutput(
        await client.users.identities.delete({
          params: {
            userId: mutationInput.userId,
            authSource: mutationInput.identity.authSource,
            externalUserId: mutationInput.identity.externalUserId
          }
        }),
        input.heldMessage
      ),
    onSuccess: () => {
      invalidateSuperadminUsers();
      invalidateAuditEvents();
    }
  });
  const resetUserPassword = useMutation({
    // This call is never held for an approval: it sets a password and keeps no answer.
    mutationFn: (mutationInput: { userId: string; password: string }) =>
      client.users.password.reset({
        params: { userId: mutationInput.userId },
        body: { password: mutationInput.password }
      }),
    onSuccess: () => {
      // A first one-time password creates the person's password sign-in.
      invalidateSuperadminUsers();
      invalidateAuditEvents();
    }
  });
  const resetUserTwoFactor = useMutation({
    mutationFn: async (userId: string) =>
      completedOutput(
        await client.users.two_factor.reset({ params: { userId } }),
        input.heldMessage
      ),
    onSuccess: () => {
      invalidateSuperadminUsers();
      invalidateAuditEvents();
    }
  });
  const sendUserInvitation = useMutation({
    mutationFn: async (userId: string) =>
      completedOutput(
        await client.users.invitation.send({ params: { userId } }),
        input.heldMessage
      ),
    onSuccess: () => {
      invalidateSuperadminUsers();
      invalidateAuditEvents();
    }
  });

  return {
    createUser,
    updateUser,
    deleteUser,
    upsertUserIdentity,
    deleteUserIdentity,
    resetUserPassword,
    resetUserTwoFactor,
    sendUserInvitation,
    isPending:
      createUser.isPending ||
      updateUser.isPending ||
      deleteUser.isPending ||
      upsertUserIdentity.isPending ||
      deleteUserIdentity.isPending ||
      resetUserPassword.isPending ||
      resetUserTwoFactor.isPending ||
      sendUserInvitation.isPending
  };
}

function markThreadRunCancelling(
  thread: ConversationThreadSnapshot | undefined,
  runId: string
): ConversationThreadSnapshot | undefined {
  if (!thread?.activeRun || thread.activeRun.run.id !== runId) {
    return thread;
  }
  return {
    ...thread,
    activeRun: {
      run: {
        ...thread.activeRun.run,
        status: "cancelling",
        updatedAt: new Date().toISOString()
      },
      projection: {
        ...thread.activeRun.projection,
        status: "cancelling"
      }
    }
  };
}
